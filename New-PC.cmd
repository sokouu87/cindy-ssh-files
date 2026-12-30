@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
set "GIT_DIR="
set "GIT_WORK_TREE="
set "PROBE="
if /i "%~1"=="--check" set "PROBE=1"
if not defined PROBE title Cindy - New PC
pushd "%SystemRoot%\System32" || exit /b 1
set "DIALOG_TITLE=Cindy - New PC"
set "WINGET=%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe"
set "PF=%ProgramFiles%"
if defined ProgramW6432 set "PF=%ProgramW6432%"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
:probe
echo.
echo    Cindy  /  新电脑准备
echo    请用本人 Windows 账号运行。这里仅检查环境，不读取或复制个人密钥。
echo.
set "NODEOK="
set "GITOK="
set "SSHOK="
set "CSOK="
set "EC=1"
set "NEED=Windows x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="AMD64" goto native
if /i "%PROCESSOR_ARCHITEW6432%"=="AMD64" goto native
echo [PC-01] 本版需要 Windows x64。
goto retry
:native
if not exist "%PS%" goto noPS
call :node "%PF%\nodejs\node.exe"
if not defined NODEOK call :node "%LOCALAPPDATA%\Programs\nodejs\node.exe"
call :git "%PF%\Git\cmd\git.exe"
if not defined GITOK call :git "%LOCALAPPDATA%\Programs\Git\cmd\git.exe"
if not defined GITOK for %%G in (git.exe) do if not "%%~$PATH:G"=="" call :git "%%~$PATH:G"
call :ssh "%SystemRoot%\System32\OpenSSH"
if not defined SSHOK call :ssh "%PF%\OpenSSH"
if not defined SSHOK call :ssh "%PF%\OpenSSH\OpenSSH-Win64"
if exist "%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" set "CSOK=1"
if exist "%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe" set "CSOK=1"
if defined NODEOK (echo    [OK] Node.js x64 24+ 和 npm) else echo    [PC-02] 缺少兼容的 Node.js x64 24+ 和 npm，或不在默认安装目录。
if defined GITOK (echo    [OK] Git 2.25+) else echo    [PC-03] 自动更新需要 Git 2.25 或更高版本。
if defined SSHOK (echo    [OK] Windows OpenSSH 客户端) else echo    [PC-04] 请在 Windows 的可选功能中安装 OpenSSH 客户端。
if defined CSOK (echo    [OK] .NET Framework) else echo    [PC-05] 缺少系统 .NET Framework 4 编译器。
set "NEED="
if not defined NODEOK set "NEED=%NEED% Node.js x64 24+ 含 npm"
if not defined GITOK set "NEED=%NEED% Git 2.25+"
if not defined SSHOK set "NEED=%NEED% OpenSSH 客户端"
if not defined CSOK set "NEED=%NEED% .NET Framework 4"
if not defined NODEOK goto needNode
if not defined GITOK goto needGit
if not defined SSHOK goto retry
if not defined CSOK goto retry
set "EC=0"
echo.
echo    PASS  环境准备好了。接下来在 Cindy 中完成个人接入。
echo.
echo    1. 完全退出并重开 Cindy，点「插件」右上角的「＋」添加插件市场。
echo    2. 来源只填 sokouu87/cindy-ssh-files ，其他两项留空。
echo    3. 安装「个人 SSH · 本机文件」，点「使用 → 我来接入」。
echo    4. 粘贴管理员私发的邀请。由本人生成密钥，只回传公钥。
echo.
echo    如果已在这台电脑接入，点「重新检测」。无需重复创建密钥。
if defined PROBE goto finish
set "DIALOG_TEXT=环境检查通过。请在 Cindy 的插件页点「＋ → 添加插件市场」，填入 sokouu87/cindy-ssh-files 。安装「个人 SSH · 本机文件」后，在「使用 → 我来接入」粘贴管理员的邀请。"
call :dialog OK Information
goto finish
:needNode
if defined PROBE goto finish
echo 官方安装页 https://nodejs.org/en/download ，选择含 npm 的 Windows x64 LTS 版。
if not exist "%WINGET%" goto retry
set "DIALOG_TEXT=在默认目录中未检测到含 npm 的 64 位 Node.js 24+。是否使用 WinGet 安装 Node.js LTS？已自行安装便携版时，可先取消并核对安装路径。"
call :dialog YesNo Question
if not "%ERRORLEVEL%"=="6" goto finish
"%WINGET%" install --id OpenJS.NodeJS.LTS --exact --source winget --architecture x64
call :node "%PF%\nodejs\node.exe"
if not defined NODEOK call :node "%LOCALAPPDATA%\Programs\nodejs\node.exe"
if defined NODEOK goto probe
echo 安装尚未生效。可从官网安装到默认目录后重试。
goto retry
:needGit
if defined PROBE goto finish
echo 官方安装页 https://git-scm.com/downloads/win
if not exist "%WINGET%" goto retry
set "DIALOG_TEXT=从 Git 市场自动更新需要 Git 2.25+。是否使用 WinGet 安装 Git for Windows？也可以选否，先从文件安装 .cindy。"
call :dialog YesNo Question
if not "%ERRORLEVEL%"=="6" goto finish
"%WINGET%" install --id Git.Git --exact --source winget --architecture x64
call :git "%PF%\Git\cmd\git.exe"
if not defined GITOK call :git "%LOCALAPPDATA%\Programs\Git\cmd\git.exe"
if defined GITOK goto probe
echo 安装尚未生效。可从官网安装到默认目录后重试。
goto retry
:noPS
echo [PC-06] 需要系统自带的 Windows PowerShell。
if defined PROBE goto finish
goto stay
:retry
if defined PROBE goto finish
echo.
set "DIALOG_TEXT=以下组件尚未就绪。%NEED% 。请按窗口里的提示安装后重试。"
call :dialog RetryCancel Warning
if "%ERRORLEVEL%"=="4" goto probe
:finish
popd
exit /b %EC%
:dialog
"%PS%" -NoLogo -NoProfile -NonInteractive -STA -Command "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $answer=[System.Windows.Forms.MessageBox]::Show($env:DIALOG_TEXT,$env:DIALOG_TITLE,[System.Windows.Forms.MessageBoxButtons]::%~1,[System.Windows.Forms.MessageBoxIcon]::%~2);exit [int]$answer"
set "ANSWER=%ERRORLEVEL%"
if "%~1"=="OK" if "%ANSWER%"=="1" exit /b 1
if "%~1"=="YesNo" if "%ANSWER%"=="6" exit /b 6
if "%~1"=="YesNo" if "%ANSWER%"=="7" exit /b 7
if "%~1"=="RetryCancel" if "%ANSWER%"=="4" exit /b 4
if "%~1"=="RetryCancel" if "%ANSWER%"=="2" exit /b 2
:stay
echo %DIALOG_TEXT%
echo 按回车结束。若此窗口无法输入，请在普通 PowerShell 中执行此脚本并加 --check。
set /p "CINDY_DONE=> "
exit /b 2
:node
if not exist "%~1" exit /b 1
if not exist "%~dp1node_modules\npm\bin\npm-cli.js" exit /b 1
"%~1" -e "process.exit(process.arch==='x64' && Number(process.versions.node.split('.')[0])>=24 ? 0 : 1)" >nul 2>&1
if not errorlevel 1 set "NODEOK=1"
exit /b
:git
if not exist "%~1" exit /b 1
set "CINDY_CHECK_GIT=%~1"
"%PS%" -NoLogo -NoProfile -NonInteractive -Command "$v=(& $env:CINDY_CHECK_GIT --version); if ($v -match '^git version (\d+\.\d+)' -and [version]$Matches[1] -ge [version]'2.25') {exit 0}; exit 1" >nul 2>&1
if not errorlevel 1 set "GITOK=1"
exit /b
:ssh
if exist "%~1\ssh.exe" if exist "%~1\ssh-keygen.exe" if exist "%~1\ssh-add.exe" set "SSHOK=1"
exit /b
