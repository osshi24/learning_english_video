# Setup

## Mac

1. Cài Xcode Command Line Tools (nếu chưa có):
   ```
   xcode-select --install
   ```

2. Cài Node.js 18+ từ https://nodejs.org

3. Chạy:
   ```
   npm install
   npm start
   ```

## Windows

1. Cài Node.js 18+ từ https://nodejs.org

2. Cài Visual Studio Build Tools (cần để compile whisper.cpp):
   - Tải tại: https://aka.ms/vs/17/release/vs_BuildTools.exe
   - Tick chọn: **Desktop development with C++**

3. Cài CMake từ https://cmake.org/download  
   (tick "Add to PATH" khi cài)

4. Mở terminal, chạy:
   ```
   npm install
   npm start
   ```

## Lần đầu chạy

- `npm install` mất **5-10 phút** vì phải compile whisper.cpp
- Lần đầu xử lý video: tải model AI ~142MB (cần internet, chỉ 1 lần)
- Các lần sau dùng cache, nhanh hơn nhiều

## Sử dụng

Mở http://localhost:3000 → Paste YouTube URL → Bắt đầu

**Phím tắt trong trang:**
- `←` / `→`: câu trước / tiếp
- `R`: nghe lại câu hiện tại
- `Enter` (trong ô gõ): kiểm tra đáp án
