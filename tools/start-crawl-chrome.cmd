@echo off
chcp 65001 >nul
setlocal

REM ============================================================
REM  抓取专用 Chrome 启动器（固定端口 + 固定 profile）
REM  与 start-chrome-cdp.cmd 的区别：
REM    * 本脚本【绝不 taskkill 任何 Chrome】，不碰用户主浏览器
REM    * 用独立 profile，与主浏览器完全隔离
REM  用法：双击即可。已有实例在跑会直接复用，不重复启动。
REM ============================================================

set PORT=9222
set CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe"
set PROFILE=C:\Users\sun\.workbuddy\skills\web-analysis-ai\profiles\maimai.cn
set ENGINE=C:\Users\sun\.workbuddy\skills\web-analysis-ai

REM 1) 端口已在跑 → 直接复用
curl -s --noproxy 127.0.0.1 --max-time 3 http://127.0.0.1:%PORT%/json/version > "%TEMP%\cdp_probe.txt" 2>nul
findstr /I "webSocketDebuggerUrl" "%TEMP%\cdp_probe.txt" >nul 2>&1
if not errorlevel 1 (
  echo [=] 端口 %PORT% 已就绪，直接复用现有实例。
  goto :doctor
)

if not exist %CHROME% (
  echo [x] 未找到 Chrome: %CHROME%
  goto :end
)

echo [i] 启动抓取专用 Chrome（profile: %PROFILE%）...
start "" %CHROME% --remote-debugging-port=%PORT% --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check

REM 2) 轮询等端口就绪（最多 ~20 秒）
set /a N=0
:wait
ping -n 2 127.0.0.1 >nul
curl -s --noproxy 127.0.0.1 --max-time 2 http://127.0.0.1:%PORT%/json/version > "%TEMP%\cdp_probe.txt" 2>nul
findstr /I "webSocketDebuggerUrl" "%TEMP%\cdp_probe.txt" >nul 2>&1
if not errorlevel 1 (
  echo [√] 端口 %PORT% 已就绪。
  goto :doctor
)
set /a N+=1
if %N% LSS 10 goto :wait
echo [x] 端口 %PORT% 未起来。若主 Chrome 正在运行，请先由你手动关闭它再重试（本脚本不会替你杀进程）。
goto :end

:doctor
echo.
echo === 登录态自检 ===
cd /d "%ENGINE:\=\%"
node lib\research.js --doctor --sites=maimai,xiaohongshu 2>nul

:end
echo.
pause
