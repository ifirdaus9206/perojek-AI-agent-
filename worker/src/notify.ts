// Notifikasi Telegram pilihan untuk pemilik (senyap jika ENV belum ditetapkan)
export async function notifyOwner(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;

  try {
    const dashboardUrl = process.env.DASHBOARD_URL;
    const bodyText = dashboardUrl ? `${text}\n\nDashboard: ${dashboardUrl}` : text;

    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      signal: AbortSignal.timeout(8_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: bodyText.slice(0, 3800),
        disable_web_page_preview: true,
      }),
    });
  } catch (err) {
    console.error('Gagal hantar notifikasi Telegram:', err);
  }
}
