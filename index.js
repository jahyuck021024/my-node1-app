const axios = require('axios');
const { sendTelegramMessage } = require('./telegram.js');

const CANDLE_COUNT = 5000;
const EMA5_N = 5, EMA72_N = 72;
const ALERT_GAP = 60 * 60 * 1000; // 1시간 중복알림 제한
const BASE_URL = 'https://www.okx.com';

let marketSymbols = [];
let candlesMap = {}; // {symbol: [candles]}
let lastAlertTime = {}; // {'symbol-type': timestamp}
let pendingAlerts = [];

// EMA 계산 (OKX 공식)
function calculateEMA(closes, N) {
    const k = 2 / (N + 1);
    let emaArr = [];
    let sma = closes.slice(0, N).reduce((a, b) => a + b, 0) / N;
    for (let i = 0; i < closes.length; i++) {
        if (i === N - 1) {
            emaArr[i] = sma;
        } else if (i > N - 1) {
            emaArr[i] = closes[i] * k + emaArr[i - 1] * (1 - k);
        } else {
            emaArr[i] = null; // 아직 초기값 이전
        }
    }
    return emaArr;
}

// OKX USDT 무기한 선물 종목 리스트 가져오기 (USD-SWAP 완전 제외)
async function fetchSymbols() {
    const url = `${BASE_URL}/api/v5/public/instruments?instType=SWAP&ccy=USDT`;
    const { data } = await axios.get(url);
    const symbols = data.data
        .map(obj => obj.instId)
        .filter(instId => instId.endsWith('-USDT-SWAP'));
    return symbols;
}

// OKX 5분봉 데이터 페이징으로 5000개 불러오기
async function fetchCandles(symbol, count = CANDLE_COUNT) {
    let all = [];
    let after = undefined;
    while (all.length < count) {
        const url = `${BASE_URL}/api/v5/market/candles?instId=${symbol}&bar=5m&limit=100${after ? `&after=${after}` : ''}`;
        const { data } = await axios.get(url);
        let arr = data.data;
        if (!arr || arr.length === 0) break;
        arr.reverse(); // OKX는 최신→과거, 오름차순 정렬 위해
        all = arr.concat(all);
        if (all.length >= count) break;
        after = arr[0][0];
        await new Promise(res => setTimeout(res, 150)); // API rate limit 대기
    }
    // candle: [timestamp, open, high, low, close, volume, ...]
    return all.slice(-count).map(row => ({
        ts: Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volume: Number(row[5]),
    }));
}

// 슬라이딩 윈도우로 5분봉 갱신
async function updateCandle(symbol) {
    const url = `${BASE_URL}/api/v5/market/candles?instId=${symbol}&bar=5m&limit=2`;
    const { data } = await axios.get(url);
    let arr = data.data;
    if (!arr || arr.length < 2) return;
    arr.reverse();
    const lastCandle = {
        ts: Number(arr[1][0]),
        open: Number(arr[1][1]),
        high: Number(arr[1][2]),
        low: Number(arr[1][3]),
        close: Number(arr[1][4]),
        volume: Number(arr[1][5]),
    };
    let cs = candlesMap[symbol];
    if (cs.length && cs[cs.length - 1].ts === lastCandle.ts) return;
    cs.push(lastCandle);
    if (cs.length > CANDLE_COUNT) cs.shift();
}

// 골든/데드크로스 판별
function detectCross(symbol) {
    const candles = candlesMap[symbol];
    if (!candles || candles.length < EMA72_N + 2) return;
    const closes = candles.map(c => c.close);
    const ema5 = calculateEMA(closes, EMA5_N);
    const ema72 = calculateEMA(closes, EMA72_N);
    const idx = closes.length - 2;
    if (ema5[idx - 1] == null || ema72[idx - 1] == null) return;

    // 골든크로스
    if (ema5[idx - 1] < ema72[idx - 1] && ema5[idx] > ema72[idx]) {
        sendCrossAlert(symbol, '지지');
    }
    // 데드크로스
    if (ema5[idx - 1] > ema72[idx - 1] && ema5[idx] < ema72[idx]) {
        sendCrossAlert(symbol, '저항');
    }
}

// 1시간 중복 제한, 묶음 큐에 넣기
function sendCrossAlert(symbol, type) {
    const key = symbol + '-' + type;
    if (!lastAlertTime[key] || Date.now() - lastAlertTime[key] > ALERT_GAP) {
        lastAlertTime[key] = Date.now();
        pendingAlerts.push({ symbol, type });
    }
}

// 5분마다 한번씩 묶어서 알림 (EMA 값 없이)
async function sendPendingAlerts() {
    if (!pendingAlerts.length) return;
    let msg = '5분봉\n\n';
    for (const { symbol, type } of pendingAlerts) {
        msg += `${symbol.split('-')[0]} ${type} 발생\n`;
    }
    await sendTelegramMessage(msg.trim());
    pendingAlerts = [];
}

// 메인 루프
async function main() {
    console.log('종목 리스트 불러오는 중...');
    marketSymbols = await fetchSymbols();
    console.log('총 종목 수:', marketSymbols.length);

    // 각 종목별 초기 5000개 봉 데이터 불러오기
    for (let i = 0; i < marketSymbols.length; i++) {
        const symbol = marketSymbols[i];
        try {
            console.log(`[${i + 1}/${marketSymbols.length}] ${symbol} 캔들 불러오는 중...`);
            const candles = await fetchCandles(symbol, CANDLE_COUNT);
            candlesMap[symbol] = candles;
        } catch (e) {
            console.error(symbol, '초기화 에러:', e.message);
        }
        await new Promise(res => setTimeout(res, 200)); // API rate limit 대기
    }
    console.log('초기화 완료!');

    // 5분마다 전체 갱신 루프
    setInterval(async () => {
        console.log('갱신 시작:', new Date().toLocaleString());
        for (const symbol of marketSymbols) {
            try {
                await updateCandle(symbol);
                detectCross(symbol);
            } catch (e) {
                console.error(symbol, '갱신 에러:', e.message);
            }
            await new Promise(res => setTimeout(res, 100)); // 속도 조절
        }
        await sendPendingAlerts();
        console.log('알림 및 갱신 완료:', new Date().toLocaleString());
    }, 5 * 60 * 1000);

    // 첫 루프 즉시 수행
    setTimeout(async () => {
        for (const symbol of marketSymbols) {
            try {
                await updateCandle(symbol);
                detectCross(symbol);
            } catch (e) {}
        }
        await sendPendingAlerts();
    }, 10000);
}

main().catch(console.error);
