// telegram.js
const axios = require('axios');
const TELEGRAM_TOKEN = '7544580589:AAFDPjnxCubOFrLtO1p8KTarTf4fmikc-3I';
const CHAT_ID = '6067290538';

async function sendTelegramMessage(msg) {
    try {
        await axios.post(
            `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`,
            {
                chat_id: CHAT_ID,
                text: msg,
            }
        );
    } catch (e) {
        console.error('Telegram Error:', e.message);
    }
}

module.exports = { sendTelegramMessage };
