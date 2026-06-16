# Setup

## Yêu cầu

- **Node.js 18+** — tải tại <https://nodejs.org>
- Kết nối internet lần đầu (tải Whisper model + yt-dlp binary tự động)

## Chạy

```bash
npm install
npm start
```

Mở trình duyệt: <http://localhost:3000>

## Lần đầu chạy

| Bước | Thời gian | Ghi chú |
| --- | --- | --- |
| `npm install` | 1–3 phút | Tải các package JS (không cần compile) |
| Khởi động server | vài giây | Tự tải yt-dlp binary ~10MB nếu chưa có |
| Xử lý video đầu tiên | 1–2 phút | Tải Whisper model ~150MB (chỉ 1 lần duy nhất) |

Từ lần thứ 2: video đã xử lý dùng cache, gần như tức thì.

## Hệ điều hành

| OS | Trạng thái |
| --- | --- |
| macOS (Intel + Apple Silicon) | ✅ |
| Linux (x64) | ✅ |
| Windows 10/11 | ✅ |

**Windows**: nếu lỗi ffmpeg, tải Visual C++ Redistributable:
<https://aka.ms/vs/17/release/vc_redist.x64.exe>

## Thư mục dữ liệu

- `downloads/` — video đã tải và transcript (tạo tự động, không commit)
- `bin/` — yt-dlp binary (tải tự động, không commit)
