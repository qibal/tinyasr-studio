@echo off
cd /d "%~dp0"
echo Building portable TinyASR-Studio.exe ...
pyinstaller --noconfirm --clean --onefile --windowed ^
  --name "TinyASR-Studio" ^
  --icon "assets\icon.ico" ^
  --add-data "web;web" ^
  --add-data "assets;assets" ^
  --hidden-import "clr" ^
  --hidden-import "pythonnet" ^
  --hidden-import "webview.platforms.edgechromium" ^
  --hidden-import "webview.platforms.winforms" ^
  --exclude-module "pythoncom" ^
  --exclude-module "pywintypes" ^
  --exclude-module "win32com" ^
  --exclude-module "PyQt5" ^
  --exclude-module "PyQt6" ^
  --exclude-module "PySide2" ^
  --exclude-module "PySide6" ^
  --exclude-module "qtpy" ^
  --exclude-module "gi" ^
  --exclude-module "cefpython3" ^
  --exclude-module "tkinter" ^
  --exclude-module "numpy" ^
  --exclude-module "scipy" ^
  --exclude-module "matplotlib" ^
  --exclude-module "PIL" ^
  --exclude-module "jinja2" ^
  app.py
if %errorlevel% neq 0 (
    echo Build failed.
    exit /b 1
)
echo Done: dist\TinyASR-Studio.exe
