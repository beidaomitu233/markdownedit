@echo off
echo ========================================
echo   MarkdownEdit - 构建脚本
echo ========================================
echo.

echo [1/3] 安装前端依赖...
call npm install
if %errorlevel% neq 0 (
    echo 错误: npm install 失败
    pause
    exit /b 1
)

echo.
echo [2/3] 开发模式启动 (Ctrl+C 退出)...
echo 提示: 首次运行需要编译 Rust，可能需要几分钟
echo.
call npm run tauri dev

pause
