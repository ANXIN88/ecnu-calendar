@echo off
chcp 65001 >nul
REM 复制为 start.bat 本地使用，勿提交含密钥的文件。

REM 火山控制台「访问密钥」中的 Access Key ID / Secret Access Key（与文档 Region=cn-north-1 Service=cv 签名一致）
set VOLC_ACCESSKEY=
set VOLC_SECRETKEY=

REM 可选：若文档更新了算法标识，可覆盖默认 jimeng_seedream46_cvtob
REM set JIMENG_REQ_KEY=jimeng_seedream46_cvtob

REM 可选：轮询次数与间隔（毫秒）
REM set JIMENG_POLL_MAX=120
REM set JIMENG_POLL_INTERVAL_MS=2000

set PORT=3456
cd /d "%~dp0"
call npm install
node server.mjs
pause
