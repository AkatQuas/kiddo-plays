@echo off
chcp 65001 >nul
title QuickShare 局域网文件共享服务器
cd /d "%~dp0"

echo 启动 QuickShare 局域网文件共享服务器...
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo 错误: 未找到 node
    echo    安装说明: https://nodejs.org/
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo 安装依赖...
    call npm install
    if errorlevel 1 (
        echo 依赖安装失败
        pause
        exit /b 1
    )
)

echo 依赖已就绪
echo.
echo 启动服务器...
echo 本地访问: http://localhost:9527
echo 局域网访问: http://[本机IP]:9527
echo 按 Ctrl+C 停止服务器
echo.

call npm start

pause
