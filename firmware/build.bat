@echo off
chcp 65001 >nul
setlocal
REM ============================================================================
REM  คอมไพล์ + อัปโหลด ESP32-C3 แบบเร็ว (เก็บผลคอมไพล์ไว้ถาวร ครั้งต่อไปไวมาก)
REM
REM  วิธีใช้ (ดับเบิลคลิก = คอมไพล์ + อัปโหลดโค้ดหลัก):
REM    build.bat               -> โค้ดหลัก  : คอมไพล์ + อัปโหลด (หาพอร์ตเอง)
REM    build.bat check         -> hardware_check : คอมไพล์ + อัปโหลด
REM    build.bat main COM14    -> ระบุพอร์ตเอง
REM    build.bat main noupload -> คอมไพล์อย่างเดียว
REM
REM  ** ปิด Serial Monitor ใน Arduino IDE ก่อนอัปโหลด (ไม่งั้นพอร์ตไม่ว่าง) **
REM ============================================================================

set "CLI=%LOCALAPPDATA%\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
set "FQBN=esp32:esp32:esp32c3:CDCOnBoot=cdc"
set "ROOT=%~dp0"
set "WHAT=%~1"
set "PORT=%~2"
if "%WHAT%"=="" set "WHAT=main"

REM โฟลเดอร์คอมไพล์ต้องเป็นชื่อภาษาอังกฤษล้วน (path ภาษาไทยทำให้ compiler พัง)
set "WORK=%LOCALAPPDATA%\esp32fast"
if /I "%WHAT%"=="check" (
  set "NAME=hardware_check"
  set "SRC=%ROOT%hardware_check\hardware_check.ino"
) else (
  set "NAME=esp32c3_gps_wifimanager"
  set "SRC=%ROOT%esp32c3_gps_wifimanager.ino"
)
set "SKETCH=%WORK%\sketch\%NAME%"
set "BUILD=%WORK%\build\%NAME%"

if not exist "%CLI%" (
  echo [ERROR] ไม่พบ arduino-cli ที่ "%CLI%"
  pause & exit /b 1
)

REM คัดลอกโค้ดล่าสุดจากโปรเจกต์ไปโฟลเดอร์คอมไพล์ (แก้โค้ดที่ไฟล์เดิมในโปรเจกต์ได้ตามปกติ)
if not exist "%SKETCH%" mkdir "%SKETCH%"
if not exist "%BUILD%" mkdir "%BUILD%"
copy /Y "%SRC%" "%SKETCH%\%NAME%.ino" >nul

echo ============================================================
echo  คอมไพล์: %WHAT%   (ครั้งแรกนาน ครั้งต่อไปเร็ว)
echo ============================================================
set "T0=%TIME%"
"%CLI%" compile --fqbn %FQBN% --build-path "%BUILD%" --jobs 0 "%SKETCH%"
if errorlevel 1 (
  echo.
  echo [ERROR] คอมไพล์ไม่ผ่าน
  pause & exit /b 1
)
echo เริ่ม %T0%  เสร็จ %TIME%

if /I "%PORT%"=="noupload" goto :done

if "%PORT%"=="" (
  for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "$j = & '%CLI%' board list --format json | ConvertFrom-Json; ($j.detected_ports | Where-Object { $_.port.properties.vid -eq '0x303A' -or $_.port.protocol_label -like '*USB*' } | Select-Object -First 1).port.address"`) do set "PORT=%%p"
)
if "%PORT%"=="" (
  echo [ERROR] หาพอร์ตบอร์ดไม่เจอ - เสียบสาย USB แล้วลองใหม่ หรือระบุเอง: build.bat %WHAT% COM14
  pause & exit /b 1
)

echo ============================================================
echo  อัปโหลดไปที่ %PORT%
echo ============================================================
"%CLI%" upload --fqbn %FQBN% --input-dir "%BUILD%" -p %PORT% "%SKETCH%"
if errorlevel 1 (
  echo.
  echo [ERROR] อัปโหลดไม่ผ่าน: ปิด Serial Monitor แล้วลองใหม่
  echo         ถ้ายังไม่ได้: กดปุ่ม BOOT ค้าง แล้วกด RESET 1 ครั้ง แล้วปล่อย BOOT จากนั้นรันใหม่
  pause & exit /b 1
)

:done
echo.
echo ✅ เสร็จแล้ว - เปิด Serial Monitor (115200) ดูผลได้เลย
pause
