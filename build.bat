@echo off
echo ========================================
echo   MarkdownEdit - 生产构建
echo ========================================
echo.

echo [1/2] 安装依赖...
call npm install
if %errorlevel% neq 0 (
    echo 错误: npm install 失败
    pause
    exit /b 1
)

echo.
echo [2/2] 构建发布版本...
call npm run tauri build
if %errorlevel% neq 0 (
    echo 错误: 构建失败
    pause
    exit /b 1
)

echo.
echo 构建完成！输出目录: src-tauri\target\release\bundle\
pause
