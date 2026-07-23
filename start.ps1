$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "未找到 Node.js。请先安装 Node.js 22 或更高版本：https://nodejs.org/"
}

$nodeMajor = [int]((node --version).TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 22) {
    throw "当前 Node.js 版本过低，需要 22 或更高版本。"
}

if (-not (Test-Path "node_modules")) {
    npm ci
}

npm run build
npm start
