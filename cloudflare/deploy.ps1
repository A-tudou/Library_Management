# 图书管理系统 · Cloudflare 一键部署脚本
# 用法：在 cloudflare 目录下运行  .\deploy.ps1
# 首次运行会打开浏览器登录 Cloudflare（需要你有一个免费账号）。

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host ""
Write-Host "==== 第 1 步：登录 Cloudflare ====" -ForegroundColor Cyan
npx wrangler login
if ($LASTEXITCODE -ne 0) { Write-Host "登录失败，请重试。" -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "==== 第 2 步：创建 D1 数据库（如尚未创建）====" -ForegroundColor Cyan
$cfgPath = Join-Path $PSScriptRoot "wrangler.toml"
$cfg = Get-Content $cfgPath -Raw

if ($cfg -match 'REPLACE_WITH_YOUR_D1_DATABASE_ID') {
    Write-Host "正在创建 D1 数据库 library-db ..." -ForegroundColor Yellow
    $out = (npx wrangler d1 create library-db 2>&1 | Out-String)
    Write-Host $out
    if ($out -match 'database_id\s*=\s*"([^"]+)"') {
        $dbId = $Matches[1]
        $cfg = $cfg -replace 'REPLACE_WITH_YOUR_D1_DATABASE_ID', $dbId
        Set-Content -Path $cfgPath -Value $cfg -Encoding utf8
        Write-Host ("已写入 database_id: " + $dbId) -ForegroundColor Green
    } else {
        Write-Host "无法自动解析 database_id，请把上面输出里的 database_id 手动填进 wrangler.toml 再重跑本脚本。" -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "wrangler.toml 中已有 database_id，跳过创建。" -ForegroundColor Green
}

Write-Host ""
Write-Host "==== 第 3 步：写入随机会话密钥（如尚未配置）====" -ForegroundColor Cyan
if ($cfg -notmatch 'TOKEN_SECRET') {
    $secret = -join (1..32 | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
    $cfg = $cfg.TrimEnd() + "`r`n`r`n[vars]`r`nTOKEN_SECRET = `"$secret`"`r`n"
    Set-Content -Path $cfgPath -Value $cfg -Encoding utf8
    Write-Host "已生成随机 TOKEN_SECRET 并写入 wrangler.toml" -ForegroundColor Green
} else {
    Write-Host "已存在 TOKEN_SECRET，跳过。" -ForegroundColor Green
}

Write-Host ""
Write-Host "==== 第 4 步：部署到 Cloudflare ====" -ForegroundColor Cyan
npx wrangler deploy

if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "部署完成！访问上面输出的网址即可使用（末尾不带路径，直接打开首页）。" -ForegroundColor Green
} else {
    Write-Host "部署失败，请查看上方错误信息。" -ForegroundColor Red
    exit 1
}