# ShipQ

[English documentation](README.md)

한 대의 로컬 Mac에서 iOS·macOS·Android 앱별로 심사 대기열을 관리한다. 바이너리는 미리 업로드해야 한다. 외부 계정 등록, 바이너리 업로드, 스토어 로그인, 데몬 설치는 수행하지 않는다. Apple·Google과 무관한 독립 도구다.

<img src=".github/assets/dashboard-ko.png" alt="ShipQ 대시보드: 앱별 심사 상태, 제출 대기열, 심사 이력을 한눈에 보여 주는 화면" width="1240">

메뉴바 팝오버에서는 모든 앱의 스토어 심사 상태를 한눈에 볼 수 있다:

<img src=".github/assets/popover-ko.png" alt="앱별 심사 상태와 요약 수치를 보여 주는 ShipQ 메뉴바 팝오버" width="420">

*데모 데이터로 찍은 화면.*

화면과 CLI는 한국어·영어를 지원한다. `SHIPQ_LANG`을 `ko` 또는 `en`으로 지정하거나 설정에서 언어를 고른다.

## 데스크톱 앱 내려받기

배포 파일 위치는 <https://github.com/TaeyoungPark1005/ShipQ/releases> 이다. 아직 릴리스 파일이 보이지 않으면 아래 「소스에서 빌드와 실행」을 사용한다. 파일이 보이면 Mac에 맞는 DMG를 고른다. Apple silicon은 `arm64`, Intel은 `x64`다. DMG를 열고 `ShipQ.app`을 `응용 프로그램` 폴더로 옮긴 뒤 실행한다.

앱은 ad-hoc 서명돼 있고 Apple 공증은 받지 않았다. 첫 실행이 막히면 Apple 공식 문서 [보안 설정을 재정의해 앱 열기](https://support.apple.com/ko-kr/guide/mac-help/mh40617/mac)를 따라 앱을 한 번 열어 본 뒤 **시스템 설정** > **개인정보 보호 및 보안**에서 **그래도 열기**를 눌러 확인한다. DMG 안에서 바로 실행하지 않는다.

내려받은 앱에는 Node 호환 실행 환경과 MCP 서버가 들어 있으므로 데스크톱 앱만 쓸 때 Node.js가 필요 없다. 데이터베이스와 스토어 자격 증명은 앱에 포함되지 않는다.

내려받은 앱만 쓸 때의 범위는 다음과 같다.

- 앱 화면과 메뉴바는 조회·설정·알림용이다. 앱 등록, 대기열 추가와 승인, `autoSubmit` 변경은 화면에서 하지 않고 연결한 에이전트의 MCP 도구로 한다.
- 실제 심사 제출은 기본으로 막혀 있다. 사용자가 MCP 설정의 `env`에 `ASC_WRITE_APPROVED` 값 `"1"`(iOS·macOS) 또는 `PLAY_WRITE_APPROVED` 값 `"1"`(Android)을 직접 추가한 MCP 프로세스에서만 `shipq_tick_live`가 쓰기 승인 검사를 통과한다. 대시보드는 이 값을 만들어 주지 않는다. 대기열 항목의 사전 승인과 `confirmLive: true`도 그대로 필요하다.
- Finder로 연 앱의 주기 자동 제출은 이 환경 변수를 받지 못하므로 실제 제출로 이어지지 않는다. 현재 자동 제출은 소스 설치의 CLI와 launchd 경로가 필요하며, 그 프로세스 환경에도 같은 쓰기 승인 변수가 있어야 한다.

## 소스에서 빌드와 실행

개발하거나 데스크톱 앱 밖에서 CLI·MCP 서버를 쓰려면 이 방법을 사용한다.

### 1. 저장소 설치와 빌드

Node.js 24.12 이상과 npm이 필요하다.

```sh
git clone https://github.com/TaeyoungPark1005/ShipQ.git
cd ShipQ
npm ci
npm run build
npm test
alias shipq="$PWD/dist/cli.js"
```

개발 서버는 `npm run dev`, 빌드한 서버는 `npm start`로 실행한다. 기본 주소는 http://127.0.0.1:4780 이다. 로컬 사용자 신뢰를 전제로 하며 네트워크나 터널에 공개하지 않는다. 대시보드에서 앱 슬롯과 심사 대기열을 확인하고 앱 탐지·동기화·드라이런·일시정지를 관리한다.

### 2. 스토어 키 준비

이 절차는 데스크톱 앱과 소스 실행에 모두 적용된다.

| 관리할 앱 | 필요한 자격 증명 |
| --- | --- |
| iOS·macOS만 | App Store Connect API 팀 키 |
| Android만 | Google Play 서비스 계정 JSON 키 |
| 둘 다 | 두 자격 증명 모두 |

각 키는 사용자가 자신의 Apple·Google 계정에서 직접 발급하고 권한을 준다. ShipQ는 키 파일을 로컬에서만 읽고, 개인키는 Mac 안에서 JWT 서명에만 쓴다. 서명된 Apple JWT는 App Store Connect API로 보내고, Google Play는 서명된 JWT assertion을 Google OAuth 토큰 엔드포인트로 보낸 뒤 발급된 접근 토큰으로 Google Play Developer API를 부른다. 키 원문이 ShipQ 개발자나 별도 ShipQ 서버로 전송되지는 않는다. 선택적 Slack·Discord 알림은 정해진 상태 문구를 쓰며 자격 증명 원문은 포함하지 않는다.

대시보드 첫 단계 안내에는 복사 가능한 설정 프롬프트가 있다. 그 문구를 AI 에이전트에 붙여 넣으면 키 내용을 출력하지 않도록 지시하면서 같은 설정 절차를 안내받을 수 있다.

<details>
<summary>Google Play 서비스 계정 발급 절차</summary>

공식 문서: [Google Play Developer API 시작하기](https://developers.google.com/android-publisher/getting_started), [서비스 계정 만들기](https://docs.cloud.google.com/iam/docs/service-accounts-create), [서비스 계정 키 만들기·삭제](https://docs.cloud.google.com/iam/docs/keys-create-delete), [Play Console 권한](https://support.google.com/googleplay/android-developer/answer/9844686?hl=en)

1. [Google Cloud Console](https://console.cloud.google.com/)에서 새 프로젝트를 만들거나 기존 프로젝트를 고른다.
2. 그 프로젝트에서 [Google Play Developer API 페이지](https://console.developers.google.com/apis/api/androidpublisher.googleapis.com/)를 열고 **Enable**을 누른다. 현재 Google 문서의 이름은 Google Play Developer API이며 서비스 이름은 `androidpublisher.googleapis.com`이다.
3. **IAM & Admin** > **Service Accounts**에서 **Create service account**를 누른다. 만드는 사람에게는 `roles/iam.serviceAccountCreator` 또는 같은 권한이 필요하다. 새 서비스 계정에 프로젝트 접근 권한을 주는 선택 단계는 ShipQ 용도에서는 건너뛴다. Google의 Play 설정 절차는 앱 접근 권한을 Play Console에서 부여하며 이 용도에 필요한 Google Cloud 프로젝트 IAM 역할을 제시하지 않는다. Editor나 Owner를 주지 않는다.
4. 서비스 계정을 열고 **Keys**에서 **Add key** > **Create new key** > **JSON**을 골라 파일을 내려받는다. 키를 만들고 지우는 사람에게는 `roles/iam.serviceAccountKeyAdmin` 또는 같은 권한이 필요하다.
5. 내려받은 파일을 옮기고 권한을 제한한다. `downloaded-key.json`은 실제 파일 이름으로 바꾼다.

   ```sh
   install -d -m 700 ~/.config/shipq
   mv ~/Downloads/downloaded-key.json ~/.config/shipq/play-service-account.json
   chmod 600 ~/.config/shipq/play-service-account.json
   ```

6. [Play Console](https://play.google.com/console/)에서 **Users and permissions**를 열고 사용자 추가 흐름을 사용한다. Google API 안내는 이 버튼을 **Invite new users**로 부르고 현재 Play Console 도움말은 **Manage account**로 설명하므로 콘솔에 표시되는 버튼을 사용한다. JSON 파일의 `client_email` 값을 입력한다. JSON 파일 자체를 콘솔·채팅·저장소에 붙여 넣지 않는다.
7. 가능하면 계정 권한이 아니라 **App permissions**를 쓴다. 계정 권한은 개발자 계정의 모든 앱에 적용되고, 앱 권한은 선택한 앱에만 적용된다. ShipQ가 관리할 앱만 추가한다. 한 서비스 계정을 여러 앱에 초대해도 된다.
8. 용도에 맞는 최소 권한을 부여한다.

   - **상태 조회만:** ShipQ는 `applications.tracks.releases.list`를 호출한다. Google의 엔드포인트 문서는 `https://www.googleapis.com/auth/androidpublisher` OAuth 범위만 명시하고, 엔드포인트별로 더 좁은 Play Console 권한 대응표를 제공하지 않는다. 공식 문서에서 확인되는 가장 좁은 시작점은 앱별 **View app information (read-only)** 권한이다. [permissions API](https://developers.google.com/android-publisher/api-ref/rest/v3/grants)에서는 `CAN_VIEW_NON_FINANCIAL_DATA`에 해당한다. 모든 Console 구성에서 이 권한 하나면 충분하다고 단정하지 않고 연결 시험으로 확인한다.
   - **실제 production 제출:** 읽기 권한을 유지하고 **Release to production, exclude devices, and use Play App Signing** (`CAN_MANAGE_PUBLIC_APKS`)도 부여한다. ShipQ는 edit을 만들고 production 트랙을 바꾼 뒤 검증하고 commit한다. Google 권한 정의는 이 권한이 production release를 만들고 수정하고 출시할 수 있다고 설명하며, 더 좁은 production release 권한은 권한 참조에 없다.
   - **테스트 트랙 동반 제출:** ShipQ의 선택적 `companionTracks`를 쓰면 같은 edit에서 그 트랙도 바꾸므로 **Release apps to testing tracks** (`CAN_MANAGE_TRACK_APKS`)도 부여한다.

9. ShipQ에 Android 앱을 등록한 뒤 대시보드 안내의 **연결 테스트** 또는 MCP `shipq_setup_verify`를 실행한다. 읽기만 수행하며 1분에 한 번으로 제한되므로 production 출시 권한까지 증명하지는 않는다. 등록된 Android 앱이 없으면 Google Play 검증은 건너뛴다.

</details>

<details>
<summary>App Store Connect API 키 발급 절차</summary>

공식 문서: [API 키 만들기](https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api), [토큰 생성](https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests), [앱 제출](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app/), [역할 권한](https://developer.apple.com/help/app-store-connect/reference/account-management/role-permissions/)

1. Admin 계정으로 [App Store Connect](https://appstoreconnect.apple.com/)에 로그인한다. Apple 문서는 팀 API 키 생성에 Admin 계정이 필요하다고 설명한다.
2. **Users and Access** > **Integrations** > **App Store Connect API**로 이동하고 **Team Keys**를 선택한다.
3. **Generate API Key** 또는 추가(**+**)를 누르고 참고용 이름을 입력한 뒤 키의 접근 역할을 고른다.
4. ShipQ의 실제 제출까지 쓰려면 **App Manager**를 고른다. Apple의 앱 제출 문서는 Account Holder·Admin·App Manager 역할만 제출할 수 있다고 적으므로, 그중 가장 낮은 권한은 App Manager다. 팀 키는 역할과 무관하게 모든 앱에 접근하며 특정 앱으로 범위를 줄이는 팀 키는 없다.
5. **Generate**를 누르고 Integrations 페이지에 표시되는 **Key ID**와 **Issuer ID**를 복사한다.
6. 비공개 `.p8` 키를 바로 내려받는다. Apple은 비공개 키를 한 번만 내려받게 하고 사본을 보관하지 않는다.
7. 키를 ShipQ 기본 위치에 두고 두 파일 권한을 제한한다. 예시 ID는 실제 값으로 바꾼다.

   ```sh
   install -d -m 700 ~/.appstoreconnect/private_keys ~/.config/shipq
   mv ~/Downloads/AuthKey_ABCD123456.p8 ~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8
   chmod 600 ~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8
   ```

   `~/.config/shipq/asc-credentials.json`:

   ```json
   {
     "key_id": "ABCD123456",
     "issuer_id": "00000000-0000-0000-0000-000000000000",
     "key_path": "~/.appstoreconnect/private_keys/AuthKey_ABCD123456.p8"
   }
   ```

   ```sh
   chmod 600 ~/.config/shipq/asc-credentials.json
   ```

   `key_path`의 상대 경로는 JSON 파일이 있는 폴더 기준이며 `~`도 쓸 수 있다. 생략하면 `~/.appstoreconnect/private_keys/AuthKey_<key_id>.p8`을 찾는다.

8. 대시보드 안내의 **연결 테스트** 또는 MCP `shipq_setup_verify`를 실행한다. App Store Connect 검증은 읽기 전용 `GET /v1/apps?limit=1` 요청이므로 그 키의 역할이 앱을 제출할 수 있는지까지 증명하지는 않는다.

ShipQ는 Apple의 individual API key를 지원하지 않는다. ShipQ는 issuer ID를 요구하고 팀 키용 `iss` JWT payload만 만든다. Apple 문서의 individual key는 issuer를 쓰지 않고 `sub`를 쓴다.

</details>

<details>
<summary>자주 막히는 곳과 키 유출 대응</summary>

- **Google 서비스 계정 키 생성이 막힘:** 조직이 `iam.disableServiceAccountKeyCreation` 또는 `iam.managed.disableServiceAccountKeyCreation`을 적용했을 수 있다. Google은 2024년 5월 3일 이후 만든 조직에 이 제약이 기본 적용된다고 설명한다. 조직 관리자에게 예외 프로젝트나 승인된 다른 자격 증명 경로를 요청하고 정책을 우회하지 않는다. [서비스 계정 사용 제한](https://docs.cloud.google.com/organization-policy/restrict-service-accounts) 참고.
- **Google API 사용 설정 누락:** 서비스 계정이 있는 것과 같은 Google Cloud 프로젝트에서 Google Play Developer API를 사용 설정했는지 확인한다.
- **Play Console 권한 누락·반영 지연:** **Users and permissions**에 정확한 서비스 계정 이메일이 있는지, 권한이 다른 앱이나 계정 전체가 아니라 대상 앱에 있는지 확인한다. Google permissions API 문서는 개발자 계정 수준 권한 변경 반영에 최대 48시간이 걸릴 수 있다고 적지만, 앱 수준 권한의 최대 반영 시간은 명시하지 않는다.
- **Apple Key ID·Issuer ID 오타:** **Users and Access** > **Integrations**에서 두 값을 다시 복사한다. Key ID는 서명에 쓰는 `.p8` 파일과 같은 키여야 한다.
- **키가 채팅·화면 캡처·이슈·커밋·로그에 노출됨:** 유출된 것으로 처리한다. 키 원문을 이슈나 대화에 붙이지 않는다. Apple 키는 App Store Connect에서 폐기하고([API 키 폐기](https://developer.apple.com/documentation/appstoreconnectapi/revoking-api-keys)), Google 서비스 계정 키는 IAM에서 삭제한 뒤([서비스 계정 키 만들기·삭제](https://docs.cloud.google.com/iam/docs/keys-create-delete)) 새 키를 발급해 교체한다.

</details>

Google Play 서비스 계정 JSON 파일 형식은 다음과 같다. 개인키를 손으로 입력하지 말고 내려받은 파일을 그대로 둔다.

```json
{
  "type": "service_account",
  "client_email": "shipq@example.iam.gserviceaccount.com",
  "private_key": "-----BEGIN PRIVATE KEY-----\n예시\n-----END PRIVATE KEY-----\n"
}
```

앱별로 다른 Google 키를 쓰려면 `~/.config/<앱 이름>/play-service-account.json` 또는 앱의 `playKeyPath`를 사용한다.

### 3. MCP 연결

실행 중인 설치 형태에 맞는 JSON, Codex TOML, 설정 프롬프트는 대시보드 설정 안내가 생성하므로 이 값을 우선 사용한다. 소스에서 `npm run build`를 마친 경우 MCP 클라이언트의 명령은 `node`, 인수는 이 저장소의 절대 경로 `/절대경로/ShipQ/dist/mcp/index.js`로 지정한다. JSON 설정 예시는 다음과 같다.

```json
{
  "mcpServers": {
    "shipq": {
      "command": "node",
      "args": ["/절대경로/ShipQ/dist/mcp/index.js"]
    }
  }
}
```

TOML을 쓰는 클라이언트는 같은 값을 `mcp_servers.shipq` 아래에 둔다. MCP 서버는 stdio만 사용하며 HTTP 서버가 필요 없다.

내려받은 앱을 `응용 프로그램`에 둔 경우 생성되는 설정은 앱 자체를 실행 환경으로 사용한다.

```json
{
  "mcpServers": {
    "shipq": {
      "command": "/Applications/ShipQ.app/Contents/MacOS/ShipQ",
      "args": ["/Applications/ShipQ.app/Contents/Resources/app.asar/dist-electron/src/mcp/index.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

앱을 다른 폴더에 뒀다면 이 예시를 손으로 고치지 말고 실행 중인 앱의 대시보드 설정 안내에 표시된 값을 복사한다. macOS App Translocation이나 DMG 안에서 실행 중이면 설정 복사를 제공하지 않고 앱을 옮기라고 안내한다.

### 4. 앱 탐지와 등록

프로젝트들이 들어 있는 상위 폴더를 지정해 후보를 찾는다.

```sh
shipq apps discover --root ~/Projects
```

`--root`를 생략하면 `SHIPQ_PROJECTS_ROOT`, 그 다음 이미 등록된 앱들의 `repoPath` 부모 폴더를 사용한다. 셋 다 없으면 탐지하지 않고 폴더를 요구한다. 발견 결과는 후보이며 자동 등록되지 않으므로 앱별 식별자와 플랫폼을 검토한 뒤 등록한다.

```sh
shipq apps add --slug example-ios --platform ios --bundle-id com.example.app --repo-path /path/to/repo
shipq serve
```


## 등록과 운영

```sh
shipq apps add --slug example-ios --platform ios --bundle-id com.example.app --repo-path /path/to/repo
shipq apps add --slug example-mac --platform macos --bundle-id com.example.app --repo-path /path/to/repo --release-type MANUAL
shipq apps add --slug example-play --platform android --package-name com.example.app --repo-path /path/to/repo
shipq apps list
shipq queue add --app-id 1 --version 1.2.0 --build 123456789 --notes '{"ko":"안정성을 개선했습니다."}'
shipq queue list
shipq queue approve 1
shipq tick --dry-run
shipq sync --app-id 1
shipq apps pause 1
shipq apps resume 1
shipq queue unapprove 1
shipq queue reorder 1 1
shipq queue cancel 1
```

예시 ID는 실제 목록에서 확인한 값으로 바꾼다. Apple의 build는 ASC 리소스 ID, Android는 versionCode다. 발견 결과는 후보이며 자동 등록되지 않는다. 앱별로 식별자와 플랫폼을 검토한다.

- `sync`는 스토어 읽기만 수행한다. 로컬 DB에는 상태·경고·리젝에 따른 일시정지를 반영한다.
- `tick --dry-run`은 동기화 뒤 제출 후보를 계산한다. 원격 제출이나 큐 소비는 없다.
- 실제 제출은 운영자 승인 이후에만 사용한다. `tick --live`, 해당 항목 사전 승인, 빈 슬롯, 앱 및 전역 일시정지 해제, 해당 프로세스 환경의 `ASC_WRITE_APPROVED=1` 또는 `PLAY_WRITE_APPROVED=1`이 모두 필요하다. 환경 변수는 운영자 승인을 대신하지 않는다. 자동 제출은 앱별 기본값이 꺼짐이며, 켜져 있어도 승인된 첫 항목과 같은 안전 조건을 모두 통과해야 한다.
- 제출 도중 연결이 끊기면 실제 제출 여부가 불명확하다. 재시도 전에 반드시 스토어의 버전·빌드·심사 상태를 대조한다. 킬스위치는 이미 전송된 요청을 취소하지 않는다.

## MCP (stdio)

실행 형태별 MCP 연결 값은 위 「MCP 연결」 절과 대시보드 설정 안내를 따른다. 소스 저장소에서는 `node dist/mcp/index.js`를 직접 실행할 수 있고, 내려받은 앱은 앱 안의 MCP를 앱 실행 파일로 연다. HTTP 서버가 필요 없으며 stdout은 MCP 통신 전용이다. 도구 결과는 `structuredContent`, 호출 오류는 `isError: true`와 오류 코드로 확인한다.

- `shipq_overview`, `shipq_apps_list`, `shipq_events_list`로 상태를 읽는다. 이벤트는 최신순이며 `limit`은 1~200이다.
- `shipq_apps_discover`로 후보를 확인한다. 선택적 `root`에 프로젝트 상위 폴더를 넘길 수 있으며, 생략 시 `SHIPQ_PROJECTS_ROOT`와 등록된 앱의 부모 폴더를 사용한다. `shipq_apps_add`에 `slug`, `platform`, `repoPath`, `bundleId`(Android는 `packageName` 사용 가능)를 보낸다. `releaseType` 기본값은 `AFTER_APPROVAL`이다. `shipq_apps_update`는 숫자 `appId`와 `paused`, `autoSubmit`, `releaseType` 또는 앱별 `playKeyPath`를 받는다.
- `shipq_queue_add`는 숫자 `appId`, 문자열 `version`과 `build`, 선택적 `notes`(예: `{"ko":"안정성 개선"}`), `approved`(기본 false), `keepQueued`, Android `companionTracks`를 받는다. `shipq_queue_update`는 숫자 `itemId`와 변경할 `approved`, `position`(1부터), `notes`, `status`(취소용 `cancelled`만)를 받는다. `shipq_queue_delete`는 `itemId`로 대기·취소 항목을 삭제한다.
- `shipq_queue_list`는 기본적으로 완료·취소 항목을 제외한다. 각각 `includeCompleted`, `includeCancelled`로 포함한다. 목록과 `shipq_sync`, `shipq_tick_dry_run`은 `appId` 생략 시 전체 앱을 대상으로 한다.
- `shipq_global_pause`는 불리언 `paused`로 전체 제출을 멈추거나 재개한다. `shipq_tick_live`는 위 실제 제출 조건에 더해 단일 `appId`와 `confirmLive: true`가 필수다. MCP 프로세스에 해당 스토어의 쓰기 승인이 없으면 동기화 전에 거부한다.

## 로컬 API

아래 표는 CLI의 `shipq serve` 기준이다. Electron은 대시보드 조회와 설정·알림·POST 동기화·전역 정지 같은 모니터 경로만 허용하고 앱·큐 편집과 tick 요청은 거부한다. 변경 요청은 JSON 객체를 사용한다. 별도 명시가 없으면 전체 앱이 대상이다.

| 경로 | 동작 |
| --- | --- |
| GET /api/overview | 앱별 슬롯, 큐 요약, 전역 정지, 워커 상태 |
| GET /api/apps · POST /api/apps | 목록 · 등록: slug, platform, bundleId 또는 packageName, repoPath, releaseType |
| PATCH /api/apps/:id | paused 또는 releaseType 변경 |
| POST /api/apps/discover | 프로젝트 폴더 읽기 전용 탐지(선택 root) |
| GET /api/queue · POST /api/queue | 목록 · 추가: appId, version, build(문자열), notes(로케일별 객체) |
| PATCH /api/queue/:id | action: approve, unapprove, cancel, reorder(position 포함) 또는 notes 변경 |
| DELETE /api/queue/:id | 항목 삭제 |
| POST /api/sync | 선택: appId |
| POST /api/tick | 기본 dryRun. 라이브는 dryRun: false와 live: true를 함께 명시 |
| POST /api/settings/global-pause | paused: true 또는 false |
| GET /api/events | 최근 감사 이벤트 |

## launchd

`shipq launchd render`는 300초 간격의 dry-run plist를 표준 출력으로 보낸다. `--live`는 명시적으로만 선택한다. 실행 파일이 이동하면 다시 렌더링한다. 설치 대상은 `~/Library/LaunchAgents/com.jocoding.shipq.plist`이며, 도구가 자동 등록하지 않는다. `shipq launchd status`는 등록 상태만 조회한다. 로그인 셸의 환경 변수와 PATH는 launchd에 자동 상속되지 않는다. 렌더링 결과에는 쓰기 승인 변수가 들어가지 않으므로, 자동 제출을 쓰려면 운영자가 plist 환경에 해당 변수를 명시적으로 추가해야 한다. 키 내용과 웹훅 URL을 plist나 저장소에 넣지 않는다.

## 계정과 상태 판정

- **Apple**: 자격 증명은 `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_FILEPATH` 세 환경 변수, `~/.config/shipq/asc-credentials.json`, 기존 호환 경로 `~/.blitz/asc-credentials.json` 순으로 찾는다. 환경 변수는 세 값을 함께 지정해야 하고 일부만 설정하면 다른 팀의 자격 증명과 섞지 않고 차단한다. 새 표준 파일은 `key_id`, `issuer_id`, 선택적 `key_path`를 가진다. `key_path`가 없으면 `~/.appstoreconnect/private_keys/AuthKey_<keyId>.p8`을 사용한다. 표준 파일이 있는데 형식이 깨졌으면 이전 경로로 내려가지 않고 미설정으로 실패한다. 기본 releaseType은 AFTER_APPROVAL이다. 제출 후 버전·심사·빌드 연결·releaseType을 다시 조회한다.
- **Google Play**: `GOOGLE_PLAY_JSON_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, 기존 `PLAY_SERVICE_ACCOUNT_FILE` 순으로 명시 경로를 사용한다. 없으면 앱별 `playKeyPath`, `~/.config/<앱 이름>/play-service-account.json`, 저장소의 fastlane Appfile에 선언된 존재하는 리터럴 경로, 마지막으로 공용 기본 키 `~/.config/shipq/play-service-account.json`을 차례로 탐색한다. 서비스 계정은 앱별 전용 또는 ShipQ 공용 계정을 권장하며, 다른 앱 전용 GCP 프로젝트의 계정을 복사해 공용처럼 쓰지 않는다. 공용 기본 키를 여러 앱이 쓰는 것은 정상 구성이다. 앱별 위치의 서로 다른 키 파일이 같은 계정을 공유하면 setup 결과에 경고만 표시하고 차단하지 않는다. Play Console 사용자 및 권한에서 그 계정에 각 앱의 앱 정보 보기 권한과 실제 제출에 필요한 출시 권한을 부여해야 한다. 정확한 권한 이름은 위 발급 절차를 따른다. AUTH 실패 진단에는 사용한 키 경로와 서비스 계정 이메일의 도메인만 포함하고 전체 이메일·키 내용은 노출하지 않는다. production 트랙을 대상으로 한다. [릴리즈 수명 주기](https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases/list)를 조회하며, 기존 edit ID를 `PLAY_READ_EDIT_ID`로 제공하면 edits.tracks도 확인한다. edit은 특정 패키지에 종속되므로 해당 앱 단독 sync에서만 지정한다. 읽기 요청 때문에 edit을 생성하지 않는다. 실제 제출 시 새 edit에서 트랙을 검증하고 [commit](https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit)에 `changesInReviewBehavior=ERROR_IF_IN_REVIEW`를 지정한다. 심사 중이면 취소하거나 재제출하지 않는다. 관리형 게시 설정은 자동 변경하지 않으며 MANUAL은 차단한다.
- **알림**: 리젝 시 해당 앱만 자동으로 멈추고 macOS 알림을 보낸다. 선택적으로 `SHIPQ_SLACK_WEBHOOK_URL`, `SHIPQ_DISCORD_WEBHOOK_URL` 사용. 메시지에는 slug·플랫폼·정지 사유만 포함한다. 테스트는 모의 스토어와 임시 DB를 사용한다.

## 장애 대응

CLI·서버·MCP·Electron·launchd는 같은 데이터베이스를 쓴다. 위치는 `SHIPQ_DB_PATH` → `SHIPQ_DB` → `~/.config/shipq/config.json`의 절대 경로 `databasePath` → 플랫폼 표준 위치 순으로 결정한다. macOS 표준 위치는 `~/Library/Application Support/ShipQ/shipq.db`이고 다른 데스크톱 플랫폼은 그 플랫폼의 응용 프로그램 데이터 위치다. 소스 저장소에서 실행할 때 설정된 DB와 표준 DB가 없고 저장소 `.data/shipq.db`만 있으면 복사하지 않고 그 파일을 채택해 `config.json`에 기록한다. 이전 `.data/srq.db`만 있으면 기존 방식의 일관 복사로 `.data/shipq.db`를 먼저 만들고 그 파일을 채택하며 이전 파일은 남겨 둔다. 표준 DB와 저장소 DB가 둘 다 있으면 추측하지 않고 오류로 멈춘다. 설정이 가리키는 파일이 없거나 설정이 깨졌거나 절대 경로가 아니어도 오류다. WAL 사용 중 파일 하나만 복사해 백업하지 않는다. tick과 sync는 DB 옆의 `.lock` 파일을 공유한다. 비정상 종료 후 busy가 지속되면 락에 기록된 PID와 실제 실행 중인 프로세스를 확인하고 스토어의 마지막 작업을 대조한다. 기존 실행이 종료된 것이 확실할 때만 남은 락을 수동 정리한다.

승인된 대기 항목 중 position, id 순으로 앱당 한 건씩 처리한다. 노트·앱 경로·릴리즈 설정을 수정하면 재승인이 필요하다. 심사 거절 원인을 해결한 후 상태를 동기화하고 명시적으로 앱을 재개한다. `uncertain`은 응답 유실 등으로 원격 결과를 확정하지 못한 상태다. 동일 버전과 빌드의 후속 증거가 없으면 추가 제출을 차단한다. 다른 빌드를 임의로 재등록해 우회하지 않는다.

## 승인 전 확인

심사 연락처와 메타데이터는 스토어에 미리 설정하고 운영자가 확인한다. 이 도구는 연락처를 덮어쓰지 않는다. 등록 시 노트는 생략할 수 있지만 제출 전에는 대상 로케일별 노트를 채워야 한다. 제출 전 검증 실패는 승인을 해제하고 대기 상태로 돌린다. 원격 쓰기 이후 실패는 자동 재시도하지 않는다. Play 최초 출시처럼 기존 릴리즈를 확인할 수 없거나 20건 반환 한도로 전체 상태가 불분명하면 UNKNOWN으로 차단한다.

`npm test`는 슬롯 정책 파일의 줄·분기·함수 커버리지 100%를 요구한다. 테스트용 승인 플래그는 격리된 모의 요청에만 적용한다. 외부 서비스 연결, 실제 심사 반영과 macOS 알림 수신은 로컬 테스트의 검증 범위에 포함되지 않는다.

## macOS 메뉴바 앱

- `npm ci` 후 `npm run electron:dev`로 실행한다. `npm run electron:build`는 데스크톱 코드와 웹 자산을 준비하고, `npm run electron:pack`은 release 아래에 현재 Mac용 로컬 .app을 생성한다. `npm run electron:dist`는 arm64와 x64의 DMG·zip을 release 아래에 만든다.
- 앱은 ad-hoc 서명되고 공증되지 않는다. 패키징된 앱에는 저장소 경로와 데이터베이스가 들어가지 않으며 CLI·MCP와 같은 규칙으로 데이터베이스 위치를 정한다.
- 4780이 사용 중이면 별도 로컬 포트에서 열린다. 창을 닫아도 메뉴바에 남으며 Dock 또는 메뉴에서 다시 연다. Cmd+Q 또는 메뉴의 종료로 끝낸다.
- 실행 5분 후부터 5분마다 주기 워커가 스토어 상태를 동기화한다. 전역 정지 중에도 상태 조회는 계속한다. `autoSubmit`이 켜진 앱은 주기 실행에서 자동 제출 조건을 계산하지만 모든 라이브 안전 조건을 통과해야 한다. Finder로 연 내려받은 앱에는 셸의 쓰기 승인 변수가 없으므로 자동 제출은 실제 제출로 진행되지 않는다. 데스크톱 모니터는 앱·큐 편집과 드라이런·실제 제출 HTTP 요청을 거부한다. 새 리젝은 macOS 알림으로 표시한다. Finder에서 실행하면 셸에만 설정한 인증 환경 변수도 전달되지 않을 수 있다.
