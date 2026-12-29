# Conversation Intelligence — E2E Phase 1–5

Chạy từ root repo. **Chỉ dùng `--approve-disposable-migrations` sau khi người dùng phê duyệt áp migration vào DB E2E dùng một lần** (AGENTS.md). Trước khi có phê duyệt, kiểm tra chỉ đọc bằng:

```bash
bash scripts/conversation-intelligence/e2e/run.sh --preflight
```

Các lệnh chạy thực tế sau khi được phê duyệt:

```bash
# Liệt kê phạm vi, không khởi động dịch vụ
bash scripts/conversation-intelligence/e2e/run.sh --list

# Migration + public API + worker + UI desktop/mobile
bash scripts/conversation-intelligence/e2e/run.sh --approve-disposable-migrations

# Máy đủ RAM: trần 12 GB, heap Next.js 6 GB (đã được cho phép)
CI_E2E_MEMORY_GB=12 bash scripts/conversation-intelligence/e2e/run.sh --approve-disposable-migrations

# Backend nhẹ hơn: HTTP host chạy router public thật, bỏ Next/browser
bash scripts/conversation-intelligence/e2e/run.sh --api-only --approve-disposable-migrations
```

Cần Node/pnpm theo repo, dependencies đã cài, Docker, Linux có user systemd/cgroup và `flock`. Hai image phải có sẵn: `pgvector/pgvector:0.8.7-pg16`, `redis:7-alpine`. Script không tự pull image. Browser dùng Chromium của Playwright; có thể trỏ tới browser đã cài bằng `CI_REVIEW_CHROMIUM=/absolute/path/to/chrome`.

Không cần chạy dev server, migration hay tạo tài khoản bằng tay. Mỗi lượt tạo PostgreSQL/Redis mới với cổng ngẫu nhiên, DB tên `chatbotx_it_ci_*`, user/workspace/contact/token giả; sau đó khởi động HTTP host cho router public production và BullMQ worker thật. Lượt đầy đủ dừng HTTP host rồi khởi động Next.js cho browser. Model gọi HTTP adapter giả local. Script không nhận URL DB/Redis, token hay khóa model thật từ môi trường shell. Next bỏ nạp biến `.env`; fetch của tiến trình test chặn host ngoài loopback. Không test trên hai URL production đã dùng để tham khảo UI.

Giới hạn cả cây tiến trình Node/browser mặc định **4 GB RAM, không swap, 2 CPU**. Chọn trần khác bằng `CI_E2E_MEMORY_GB` (số nguyên 4–12); heap Next.js bằng nửa mức đó, riêng profile 4 GB giữ heap 1536 MB. Report ghi cả hai giá trị thực tế. PostgreSQL giới hạn 448 MB; Redis 96 MB riêng. Khóa `flock` ngăn hai runner chạy cùng lúc. Nếu chạm giới hạn, giữ kết quả blocked; không tăng RAM tự động. Next dùng cache riêng tại `apps/builder/.next/ci-phase12-e2e`.

## Phạm vi kiểm tra

| Nhóm | Assertions |
| --- | --- |
| Migration | Áp 5 migration CI hiện có vào baseline rỗng trên DB mới |
| Settings | Mặc định, đủ 13 mốc idle, validation, optimistic conflict |
| Quyền public API | Token chỉ đọc, sai scope, conversation workspace khác |
| Activation/timer | Tin trước bật, import, tin rỗng; tin mới dời lịch/tăng revision |
| Tự động | Producer sau persist → BullMQ → handler → HTTP model giả → kết quả/evidence lưu DB |
| Thủ công | Preview không gọi model; bấm lặp dùng chung kết quả; reuse; chặn khi ngắt provider |
| Fallback/disable/source | Provider đầu lỗi sang provider sau; hết 3 lần thử không reset bằng manual; tắt lúc đang chạy; bật lại; xóa nguồn |
| Cuộc gọi | Transcript có sẵn, dùng policy chung khi auto-chat tắt, reuse, thiếu transcript, hai request đồng thời chỉ một lượt model, token chỉ đọc |
| Hồi quy | PA02: lưu không đổi phải giữ version; PA03: reuse không phụ thuộc provider đang kết nối |
| Phase 3 | History, versions, nguồn cũ, token khác workspace; chọn version/Latest trên UI |
| Phase 4 | Issue/commitment từ worker, correction, CAS, replay, audit, standalone verification và bằng chứng |
| Phase 5 | 26 metrics, CSV, analytics scope; bốn tab, ẩn/reset/fullscreen, tải CSV, desktop/mobile |
| Browser | Đăng nhập thật, General/Settings/Back, Save luôn hiện, defaults, thứ tự provider cố định, lưu/mở lại/hủy, conflict giữ draft, Inbox manual/evidence, desktop 1440/mobile 390 |

PA02/PA03 là assertions bình thường: khi sản phẩm chưa sửa, script trả **exit 1**, không dùng skip/expected-failure để biến lỗi thành pass. Các ca khác tiếp tục và được ghi riêng. `--api-only` ghi browser là `not-run`, không tính là pass.

## Trạng thái phiên bản mở rộng

Phase 3–5 đã có script API và browser; **chưa chạy runtime DB/browser**, không kế thừa kết quả pass của runner cũ bên dưới. Preflight chỉ kiểm tra công cụ. Runner bật `CONVERSATION_INTELLIGENCE_ISSUES=true`, tái tạo baseline rỗng rồi replay năm migration liên quan; không chứng nhận toàn bộ chuỗi migration lịch sử.

## Kiểm chứng Phase 1–2 trước khi mở rộng ngày 28/12/2026

Lượt backend riêng trước khi tăng RAM: **13 passed, 3 failed, browser not-run**. Báo cáo: `test-results/conversation-intelligence/2026-12-28T06-28-19.175Z/report.json`. Ba lỗi sản phẩm còn giữ nguyên:

- GET intelligence sau completed trả 500: DTO `analysis.sources` từ chối `hash`/`acceptedAt` mà service trả về. Runner ghi từng path/schema issue; không bỏ output validation.
- PA02: Save không thay đổi vẫn tăng version.
- PA03: reuse sau ngắt provider trả 422 thay vì trả kết quả đã có.

Lượt đầy đủ `2026-12-28T06-22-43.433Z` dừng trước browser do Next.js chạm cgroup 4 GB (`oom-kill`). Sau khi người dùng cho phép tăng RAM, lượt `2026-12-28T06-41-21.540Z` khởi động ở 10 GB/heap 5120 MB rồi được nâng riêng cgroup lên 12 GB; report giữ cấu hình khởi động, `runtime-limits.json` ghi override. Lượt `2026-12-28T06-55-39.810Z` dùng 12 GB/heap 6144 MB từ đầu và chạy hết browser; sửa các timeout cold compile/điều hướng và selector dialog được kiểm lại ở lượt cuối bên dưới. Không tăng RAM tự động.

**Lượt cuối 12 GB:** `test-results/conversation-intelligence/2026-12-28T07-02-50.576Z/report.json`: **18 passed, 4 failed**, exit 1; backend/migration 13 pass + 3 fail, browser 5 pass + 1 fail. Heap Next 6144 MB, swap 0, CPU 200%; chạy hết không OOM. Snapshot cgroup gần cuối ghi peak khoảng 8,2 GiB và `oom_kill=0` trong `runtime-limits.json` (không phải phép đo peak sau cleanup).

Browser đã xác nhận General entry, Settings/General active, Back to General, Save luôn hiện, 20 defaults, provider cố định, lưu/mở lại/hủy, conflict giữ draft, Settings/Inbox desktop 1440 và mobile 390 không tràn ngang, tin mẫu hiện trong Inbox, không uncaught browser exceptions. Preview/Cancel không gọi model; confirm hiện queued nhưng đọc completed trả 500 do lỗi DTO nêu trên, nên **chưa đạt luồng hiển thị summary/source**. Đây là lỗi sản phẩm, không skip assertion. Mobile chỉ kiểm bố cục Settings/Inbox và tin mẫu, chưa kiểm toàn bộ Insights trên mobile.

Đã lưu `settings-{1440,390}.png`, `inbox-{1440,390}.png`, `failure-20.png` và `browser-trace.zip`. Cleanup đã xác nhận không còn container test hay scope runner; credential fixture đã xóa. Lượt này sửa giới hạn RAM và script test, **chưa sửa ba lỗi runtime sản phẩm**.

Lint riêng 9 file JavaScript, `node --check` và `bash -n` đạt. `pnpm lint` đạt agent-instructions/invariants, i18n và database schema gate, nhưng bước Biome toàn repo báo 282 lỗi/3 warning từ working tree có sẵn ngoài thay đổi này (ví dụ `apps/worker/package.json`, `docs/prototypes/ai-credit-usage/styles.css`). Không sửa các file đó. Lượt này chỉ thêm script/docs; chưa chạy lại typecheck/coverage hay toàn bộ public spec/CLI/MCP gates của phần sản phẩm.

## Artifacts và chẩn đoán

Mỗi lượt ghi vào `test-results/conversation-intelligence/<timestamp>/` (đã được Git ignore):

- `report.json`: từng ca passed/failed/blocked/not-run, thời gian và lỗi.
- `schema.log`, `fixture.log`, `api-server.log`, `builder.log`: lỗi setup/worker/builder.
- `browser-trace.zip`, `settings-*.png`, `inbox-*.png`, `failure-*.png`: bằng chứng browser khi đã chạy đến UI. Mở trace bằng `pnpm --filter builder exec playwright show-trace <absolute-path>`.

Thư mục artifacts chỉ owner đọc được. Trace có thể chứa session/token **test**; không publish nguyên thư mục. File credential fixture được xóa khi cleanup. Ctrl+C/SIGTERM dọn các child process và container do chính lượt chạy tạo. SIGKILL có thể ngăn cleanup: chỉ các container có label `chatbotx.ci-e2e=true` thuộc runner này; kiểm tra `docker ps -a --filter label=chatbotx.ci-e2e=true` trước khi dọn. Không xóa DB local/test của công việc khác.

## Giới hạn bằng chứng

- Đây là ingress **sau persist**, không giả lập webhook của mọi kênh. Không gửi tin cho khách.
- Kiểm thời hạn idle thật rồi đưa `dueAt` về hiện tại trong DB fixture để chạy nhanh; không chờ hết 5 phút theo đồng hồ.
- Export schema hiện tại, bỏ riêng 3 bảng CI và cột call generation trên DB **rỗng**, rồi replay 3 migration. Không chứng nhận toàn bộ lịch sử migration hay nâng cấp DB đã có dữ liệu.
- Chỉ dùng hai kết nối OpenAI-compatible giả; không chứng nhận từng vendor, ledger/quota AI Platform, lease crash recovery, retention/purge toàn bộ, permission UI theo assignment hay mọi trạng thái lỗi UI.
- HTTP host backend dùng nguyên feature router/oRPC middleware; không bao gồm Next proxy, cookie/session hay đăng ký toàn bộ publicRouter. Browser dùng Next.js thật.
- Không thay thế lint/typecheck/Vitest/coverage, i18n, public spec/CLI/MCP gates. Không coi toàn bộ Phase 1–2 đã hoàn tất chỉ vì runner này pass.
