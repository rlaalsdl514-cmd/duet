# Duet

민이와 선재, 두 사람만 쓰는 조용한 메신저.

- 화면: 이 저장소의 HTML/CSS/JS (GitHub Pages로 공개)
- 서버: Supabase 무료 플랜 (로그인 · 데이터베이스 · 실시간 · 파일 저장 · 푸시 함수)
- 보안: 데이터베이스의 행 단위 보안(RLS)으로 등록된 두 이메일만 읽고 쓸 수 있음.
  `config.js`의 주소와 publishable 키는 공개되어도 되는 값입니다.

## 파일
| 파일 | 역할 |
|---|---|
| index.html, style.css, app.js | 화면과 동작 |
| data.js | Supabase 연결 (설정이 비면 데모 모드) |
| config.js | Supabase 주소 · 공개 키 · 앱 이름 |
| sw.js | 푸시 알림을 받는 서비스 워커 |
| supabase-schema.sql | 표 · 보안 정책 · 저장소 (SQL Editor에서 실행) |
| supabase-push-setup.sql | 푸시 알림 트리거와 내부 설정 |
| supabase-push-function.ts | Edge Function `push` 코드 (JWT 검증 끔) |

## 고치고 다시 올리기
GitHub에서 파일을 고쳐 커밋하면 1~2분 뒤 사이트에 반영됩니다. 앱에서 ⌘R로 새로고침하세요.

## 서버가 잠들었을 때
Supabase 무료 프로젝트는 7일 동안 사용이 없으면 일시 정지됩니다.
supabase.com 대시보드 → duet 프로젝트 → Restore 를 누르면 다시 켜집니다.
