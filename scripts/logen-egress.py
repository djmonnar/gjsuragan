#!/usr/bin/env python3
"""로젠 고정 IP 통로를 보고 바꾼다. GitHub Actions 「Logen Egress」가 부른다.

로젠은 고정 IP(34.50.34.252)에서 온 요청만 받는다. `api` 함수는 Direct VPC 로
VPC 에 바로 나가고, VPC 의 Cloud NAT 가 그 고정 IP 를 붙인다.
예전에는 서버리스 VPC 커넥터(상시 서버 2대)를 거쳤다. 커넥터와 Direct VPC 는
같이 쓸 수 없어서, 옮길 때는 함수 설정 하나로 커넥터를 떼고 Direct VPC 를 붙인다.

  status            지금 상태만 본다. 아무것도 바꾸지 않는다.
  switch            api 함수를 커넥터에서 Direct VPC 로 옮긴다(고정 IP 그대로).
  rollback          커넥터로 되돌린다. 커넥터를 지우기 전에만 된다.
  delete-connector  아무 함수도 커넥터를 안 쓰면 옛 커넥터를 지운다.

값은 functions/index.js 의 api 옵션과 같아야 한다.
functions/test/unit/logen-egress.test.js 가 대조한다.
공개 저장소라 Actions 로그도 공개된다. 토큰은 출력하지 않는다.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

PROJECT = 'gjsuragan-60505'
REGION = 'asia-northeast3'
FUNCTION = 'api'
NETWORK = 'default'
SUBNETWORK = 'default'
DIRECT_VPC_EGRESS = 'VPC_EGRESS_ALL_TRAFFIC'
CONNECTOR = 'gjsuragan-seoul-connector'
ROUTER = 'gjsuragan-seoul-router'
NAT = 'gjsuragan-seoul-nat'
NAT_IP_NAME = 'gjs-logen-nat-ip'
LOGEN_EGRESS_IP = '34.50.34.252'

CF_BASE = 'https://cloudfunctions.googleapis.com/v2'
FUNCTIONS_URL = f'{CF_BASE}/projects/{PROJECT}/locations/{REGION}/functions'
FUNCTION_URL = f'{FUNCTIONS_URL}/{FUNCTION}'
VPCA_BASE = 'https://vpcaccess.googleapis.com/v1'
CONNECTOR_PATH = f'projects/{PROJECT}/locations/{REGION}/connectors/{CONNECTOR}'
CONNECTOR_URL = f'{VPCA_BASE}/{CONNECTOR_PATH}'
COMPUTE_URL = f'https://compute.googleapis.com/compute/v1/projects/{PROJECT}/regions/{REGION}'
VPC_FIELDS = ','.join([
    'serviceConfig.vpcConnector',
    'serviceConfig.vpcConnectorEgressSettings',
    'serviceConfig.directVpcNetworkInterface',
    'serviceConfig.directVpcEgress',
])
CONSOLE_CONNECTORS = f'https://console.cloud.google.com/networking/connectors/list?project={PROJECT}'
POLL_SECONDS = 15
POLL_LIMIT = 60  # 15분


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(f'HTTP {status}: {message}')
        self.status = status
        self.message = message


class Stop(Exception):
    """사람이 읽을 이유와 함께 멈춘다."""


def call(method, url, body=None):
    token = os.environ.get('GCP_ACCESS_TOKEN', '')
    if not token:
        raise Stop('GCP_ACCESS_TOKEN 이 없습니다.')
    data = json.dumps(body).encode('utf-8') if body is not None else None
    request = urllib.request.Request(url, data=data, method=method, headers={
        'Authorization': f'Bearer {token}',
        'Content-Type': 'application/json',
    })
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode('utf-8')
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        text = error.read().decode('utf-8', errors='replace')
        try:
            message = json.loads(text).get('error', {}).get('message', text)
        except ValueError:
            message = text
        raise ApiError(error.code, str(message)[:600]) from None


def read(url):
    """('ok', data) | ('missing', None) | ('denied', 메시지)."""
    try:
        return 'ok', call('GET', url)
    except ApiError as error:
        if error.status == 404:
            return 'missing', None
        return 'denied', str(error)


def vpc_state(function):
    config = (function or {}).get('serviceConfig') or {}
    return {
        'connector': config.get('vpcConnector') or '',
        'connector_egress': config.get('vpcConnectorEgressSettings') or '',
        'direct': config.get('directVpcNetworkInterface') or [],
        'direct_egress': config.get('directVpcEgress') or '',
    }


def uses_target_direct_vpc(state):
    if state['connector'] or len(state['direct']) != 1:
        return False
    interface = state['direct'][0]
    network = (interface.get('network') or '').rsplit('/', 1)[-1]
    subnetwork = (interface.get('subnetwork') or interface.get('network') or '').rsplit('/', 1)[-1]
    return network == NETWORK and subnetwork == SUBNETWORK and state['direct_egress'] == DIRECT_VPC_EGRESS


def uses_old_connector(state):
    return state['connector'].rstrip('/').endswith(f'/connectors/{CONNECTOR}')


def describe_vpc(state):
    if state['connector']:
        return f"서버리스 VPC 커넥터 {state['connector'].rsplit('/', 1)[-1]} ({state['connector_egress'] or '기본'})"
    if state['direct']:
        parts = []
        for interface in state['direct']:
            parts.append(f"network {interface.get('network') or '-'} / subnet {interface.get('subnetwork') or '-'}")
        egress = '모든 트래픽' if state['direct_egress'] == DIRECT_VPC_EGRESS else (state['direct_egress'] or '기본(내부 주소만)')
        return f"Direct VPC ({', '.join(parts)}, {egress})"
    return '없음 — 고정 IP 로 나가지 않습니다(로젠 401)'


def nat_problem(router):
    """NAT 가 Direct VPC 가 쓰는 서브넷을 고정 IP 로 내보내는지. 문제가 없으면 ''."""
    nats = [nat for nat in (router or {}).get('nats') or [] if nat.get('name') == NAT]
    if not nats:
        return f'라우터 {ROUTER} 에 NAT {NAT} 가 없습니다.'
    nat = nats[0]
    ranges = nat.get('sourceSubnetworkIpRangesToNat') or ''
    if ranges == 'LIST_OF_SUBNETWORKS':
        listed = [item.get('name', '').rsplit('/', 1)[-1] for item in nat.get('subnetworks') or []]
        if SUBNETWORK not in listed:
            return f'NAT 대상 서브넷에 {SUBNETWORK} 가 없습니다({", ".join(listed) or "없음"}).'
    elif not ranges.startswith('ALL_SUBNETWORKS'):
        return f'NAT 대상 설정을 알 수 없습니다({ranges or "비어 있음"}).'
    ips = [ip.rsplit('/', 1)[-1] for ip in nat.get('natIps') or []]
    if NAT_IP_NAME not in ips:
        return f'NAT 가 고정 IP {NAT_IP_NAME} 를 쓰지 않습니다({", ".join(ips) or "자동 IP"}).'
    endpoint_types = nat.get('endpointTypes') or []
    if endpoint_types and 'ENDPOINT_TYPE_VM' not in endpoint_types:
        return f'NAT 가 VM 트래픽을 받지 않습니다({", ".join(endpoint_types)}).'
    return ''


def show_status():
    print('── api 함수 ──')
    status, function = read(FUNCTION_URL)
    if status != 'ok':
        raise Stop(f'api 함수를 읽지 못했습니다: {function or "없음"}')
    print(f"  상태: {function.get('state', '?')}")
    print(f'  통로: {describe_vpc(vpc_state(function))}')

    print('── 옛 서버리스 VPC 커넥터 ──')
    status, connector = read(CONNECTOR_URL)
    if status == 'ok':
        print(f"  {connector.get('state', '?')} · {connector.get('machineType', '?')} · "
              f"최소 {connector.get('minInstances', '?')} / 최대 {connector.get('maxInstances', '?')}")
        print('  켜져 있는 동안 서버 2대 값이 듭니다(월 약 2.5만원).')
    elif status == 'missing':
        print('  없음(지워짐)')
    else:
        print(f'  읽지 못함: {connector}')

    print('── Cloud NAT ──')
    status, router = read(f'{COMPUTE_URL}/routers/{ROUTER}')
    if status == 'ok':
        problem = nat_problem(router)
        print(f'  ⚠ {problem}' if problem else f'  {NAT}: 서브넷 {SUBNETWORK} → 고정 IP {NAT_IP_NAME}')
    elif status == 'missing':
        print(f'  라우터 {ROUTER} 가 없습니다.')
    else:
        print(f'  읽지 못함: {router}')

    print('── 고정 IP ──')
    status, address = read(f'{COMPUTE_URL}/addresses/{NAT_IP_NAME}')
    if status == 'ok':
        mark = '' if address.get('address') == LOGEN_EGRESS_IP else f' ⚠ 로젠 등록 IP {LOGEN_EGRESS_IP} 와 다름'
        print(f"  {address.get('address', '?')} · {address.get('status', '?')}{mark}")
    elif status == 'missing':
        print(f'  ⚠ {NAT_IP_NAME} 가 없습니다. 로젠 화이트리스트가 무효입니다.')
    else:
        print(f'  읽지 못함: {address}')

    print(f'── 서브넷 {SUBNETWORK} ──')
    status, subnet = read(f'{COMPUTE_URL}/subnetworks/{SUBNETWORK}')
    if status == 'ok':
        print(f"  {subnet.get('ipCidrRange', '?')} · 비공개 Google 액세스 "
              f"{'켜짐' if subnet.get('privateIpGoogleAccess') else '꺼짐(Google API 도 NAT 로 나감)'}")
    elif status == 'missing':
        print('  없음')
    else:
        print(f'  읽지 못함: {subnet}')


def wait_operation(base, operation, label):
    name = operation.get('name')
    if not name:
        raise Stop(f'{label}: 작업 이름이 없습니다. {json.dumps(operation)[:300]}')
    for attempt in range(1, POLL_LIMIT + 1):
        current = operation if operation.get('done') else call('GET', f'{base}/{name}')
        if current.get('done'):
            if current.get('error'):
                raise Stop(f"{label} 실패: {current['error'].get('message', current['error'])}")
            print(f'✅ {label} 완료')
            return current
        print(f'  … {label} 진행 중 ({attempt})', flush=True)
        time.sleep(POLL_SECONDS)
        operation = {}
    raise Stop(f'{label}: 15분 안에 끝나지 않았습니다. 잠시 뒤 status 로 확인하세요.')


PERMISSION_HINT = ('권한 오류면 오류에 나온 계정에 IAM 에서 「Compute 네트워크 사용자」(roles/compute.networkUser)를 '
                   '넣고 다시 누르세요. 아래 「바뀐 뒤」가 없으면 status 로 통로가 예전 그대로인지 확인하세요.')


def patch_vpc(service_config, label):
    try:
        operation = call('PATCH', f'{FUNCTION_URL}?updateMask={VPC_FIELDS}', {'serviceConfig': service_config})
        wait_operation(CF_BASE, operation, label)
        return
    except ApiError as error:
        text = f'{label} 요청이 거절됐습니다: {error}'
    except Stop as error:
        text = str(error)
    hint = f'\n   {PERMISSION_HINT}' if 'ermission' in text or '403' in text else ''
    raise Stop(f'{text}{hint}')


def switch():
    status, function = read(FUNCTION_URL)
    if status != 'ok':
        raise Stop(f'api 함수를 읽지 못했습니다: {function or "없음"}')
    state = vpc_state(function)
    if uses_target_direct_vpc(state):
        print('이미 Direct VPC 로 옮겨져 있습니다. 바꿀 것이 없습니다.')
        return
    status, subnet = read(f'{COMPUTE_URL}/subnetworks/{SUBNETWORK}')
    if status == 'missing':
        raise Stop(f'서브넷 {SUBNETWORK}({REGION}) 가 없어 옮길 수 없습니다.')
    if status == 'denied':
        print(f'  (서브넷을 읽을 권한이 없어 확인을 건너뜁니다: {subnet})')
    status, router = read(f'{COMPUTE_URL}/routers/{ROUTER}')
    if status == 'ok':
        problem = nat_problem(router)
        if problem:
            raise Stop(f'옮기면 고정 IP 로 나가지 않습니다. {problem}')
    elif status == 'missing':
        raise Stop(f'라우터 {ROUTER} 가 없어 옮길 수 없습니다.')
    else:
        print(f'  (NAT 를 읽을 권한이 없어 확인을 건너뜁니다: {router})')
    print('api 함수의 통로를 커넥터 → Direct VPC 로 바꿉니다. 새 버전이 뜰 때까지 기존 버전이 계속 받습니다.')
    patch_vpc({
        'vpcConnector': '',
        'directVpcNetworkInterface': [{'network': NETWORK, 'subnetwork': SUBNETWORK}],
        'directVpcEgress': DIRECT_VPC_EGRESS,
    }, 'Direct VPC 로 옮기기')
    print('\n다음 순서:')
    print('  1) Deploy Functions → functions:api (코드도 같은 설정이 되게)')
    print('  2) 관리자 화면 → 배송 관리 → 택배 → 🔌 로젠 연결 확인 → ✅ 로젠 연결 정상')
    print('  3) 이 워크플로를 delete-connector 로 한 번 더 (옛 커넥터 지우기)')


def rollback():
    status, connector = read(CONNECTOR_URL)
    if status != 'ok':
        raise Stop('커넥터가 없거나 읽지 못해 되돌릴 수 없습니다. Direct VPC 쪽 문제를 고쳐야 합니다.')
    if connector.get('state') != 'READY':
        raise Stop(f"커넥터 상태가 {connector.get('state')} 라 되돌릴 수 없습니다.")
    print('api 함수의 통로를 Direct VPC → 커넥터로 되돌립니다.')
    patch_vpc({'vpcConnector': CONNECTOR_PATH, 'vpcConnectorEgressSettings': 'ALL_TRAFFIC'}, '커넥터로 되돌리기')
    print('\n⚠ functions/index.js 의 api 옵션은 아직 Direct VPC 입니다.')
    print('  코드를 되돌리기 전에는 functions:api 를 배포하지 마세요(배포가 거절되거나 다시 Direct VPC 가 됩니다).')


def delete_connector():
    status, functions = read(f'{FUNCTIONS_URL}?pageSize=200')
    if status != 'ok':
        raise Stop(f'함수 목록을 읽지 못해 지우지 않습니다: {functions or "없음"}')
    users = [item.get('name', '').rsplit('/', 1)[-1] for item in functions.get('functions') or []
             if uses_old_connector(vpc_state(item))]
    if users:
        raise Stop(f'아직 커넥터를 쓰는 함수가 있어 지우지 않습니다: {", ".join(users)}')
    status, function = read(FUNCTION_URL)
    if status != 'ok' or not uses_target_direct_vpc(vpc_state(function)):
        raise Stop('api 함수가 Direct VPC 를 쓰고 있지 않습니다. 먼저 switch 를 하세요.')
    status, connector = read(CONNECTOR_URL)
    if status == 'missing':
        print('커넥터가 이미 없습니다.')
        return
    if status != 'ok':
        raise Stop(f'커넥터를 읽지 못했습니다: {connector}')
    print(f'옛 커넥터 {CONNECTOR} 를 지웁니다. 고정 IP·NAT·라우터는 그대로 둡니다(로젠 화이트리스트 유지).')
    try:
        operation = call('DELETE', CONNECTOR_URL)
    except ApiError as error:
        if error.status == 403:
            raise Stop(f'배포용 계정에 커넥터를 지울 권한이 없습니다. 콘솔에서 {CONNECTOR} 를 골라 삭제하세요: {CONSOLE_CONNECTORS}') from None
        raise Stop(f'커넥터 삭제가 거절됐습니다: {error}') from None
    wait_operation(VPCA_BASE, operation, '커넥터 삭제')


ACTIONS = {
    'status': None,
    'switch': switch,
    'rollback': rollback,
    'delete-connector': delete_connector,
}


def main(argv):
    mode = argv[1] if len(argv) > 1 else 'status'
    if mode not in ACTIONS:
        print(f'알 수 없는 mode: {mode} ({", ".join(ACTIONS)})')
        return 2
    action = ACTIONS[mode]
    acted = False
    try:
        show_status()
        if action:
            print(f'\n══ {mode} ══')
            acted = True
            action()
            print('\n══ 바뀐 뒤 ══')
            show_status()
        return 0
    except (Stop, ApiError) as error:
        print(f'\n❌ {error}')
    if acted:
        print('\n══ 지금 상태 ══')
        try:
            show_status()
        except (Stop, ApiError) as error:
            print(f'  상태를 다시 읽지 못했습니다: {error}')
    return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
