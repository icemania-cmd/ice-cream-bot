@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === ice-cream-bot: GitHub へ送る（Vercel が自動で公開） ===
git add -A
git commit -m "feat: 承認画面からサイト（新作アイス情報）に1商品1記事を作って公開する"
git push origin main
if errorlevel 1 (
  echo.
  echo *** 送信に失敗しました。この画面を撮ってClaudeに送ってください ***
  pause
  exit /b 1
)
echo.
echo === 完了しました。1〜2分で Vercel が公開します ===
pause
