if (typeof gb === 'undefined') var gb = {};
gb.data = gb.data || {};
gb.data.pairLedger = gb.data.pairLedger || {};
gb.data.pairLedger.customStratStore = gb.data.pairLedger.customStratStore || {};
const stratStore = gb.data.pairLedger.customStratStore;

// =============================================================================
// HYPERLIQUID MICRO-SWING PERPS STRATEGY - FULLY ENHANCED DASHBOARD VERSION
// (modified: sequence requirement removed; entries now use momentum + volume + 2-high/low gap >= $0.50)
// =============================================================================
// ==================== TRADE LIMIT CONFIG ====================
const MAX_POSITIONS = 1; // Only 1 trade at a time
let activeTrades = 0;
let lastTradeSide = null;
// ==================== ADD TO YOUR STRAT STORE INIT ====================
// Add this to your stratStore initialization:
stratStore.ignoreExchangePosition = stratStore.ignoreExchangePosition || false;
stratStore.ignoreUntil = stratStore.ignoreUntil || 0;

// ==================== CONFIG ====================
const EMASHORT = 4; // updated per discussion
const EMALONG = 11; // updated per discussion
const MICRO_SWING_LOOKBACK = 7;

const MIN_PROFIT = 0.20;

const LEVERAGE = 20;
const FULLBALANCE = true;
// ==================== POSITION SIZING CONFIG ====================
const POSITION_SIZING = {
mode: "allin", // "fixed" or "percentage" or "allin"
fixedAmount: 10.01, // Fixed position size in USD
percentage: 100.0, // Percentage of balance (0.10 = 10%)
maxLeverage: 20 // Maximum leverage to use
};

const MAXRECENT = 3; // analysis uses 5 swings
const VISUALRECENT = 1; // chart shows only last 3
const TRADE_COOLDOWN_MS = 900000; // 15 min (value from earlier)
const STOPLOSS = 0.25; // optional stop-loss per trade
const ORDERRETRY = 0; // retry times on network error
const RETRYDELAYMS = 500; // delay between retries
const SLOPEMIN = 0.0007; // min adaptive slope to consider
const VOLSCORETHRESHOLDS = [25000, 45000, 650000]; // volume scoring thresholds
const SWINGSCORE_THRESHOLD = 4; // minimum total score to execute (kept for logs, but entry no longer depends on sequence)

const currentPrice = gb.data.currentPrice;
// ==================== STRAT STORE ====================

// ==================== FULL ENHANCED MICRO-SWING FUNCTIONS ====================
let currentPosition = null;
let lastTradeTime = 0; // ADD THIS LINE
// Track recent highs and lows
let recentHighs = [];
let recentLows = [];
let recentVolumes = [];

// ==================== POSITION REFRESH ====================
async function refreshPositionData() {
try {
const positions = gb.getOpenPositions ? await gb.getOpenPositions('SOLUSD') : [];
if (positions.length === 0) {
gb.data.currentQty = 0;
gb.data.currentSide = 'none';
} else {
const pos = positions[0];
gb.data.currentQty = pos.qty || pos.contracts;
gb.data.currentSide = pos.side;
}
return positions.length > 0;
} catch (err) {
console.log("❌ Failed to refresh positions:", err.message);
return false;
}
}

function estimateProfit(currentPrice, swing, balance) {
const delta = 0.10; // fixed target TP $0.10
const contracts = FULL_BALANCE ? (balance * LEVERAGE) / currentPrice : 1;
return delta * contracts;
}

function detectReversalMicroSwing(highs, lows, closes, volumes) {
const len = closes.length;
const currPrice = closes[len - 1];
const currVol = volumes[len - 1];
const volTrendInfo = trackVolumeTrend(currVol);
const volScore = getVolumeScore(currVol);
const slope = (closes[len - 1] - closes[len - 3] || 0) / (closes[len - 3] || 1);

let swing = {
    price: 0,
    spread: 0,
    score: 0,
    volScore,
    volTrend: volTrendInfo.trend,
    volTrendDir: volTrendInfo.direction,
    slope
};

// --- SHORT check ---
if (highs.length >= 2 && lows.length >= 2) {
    const H_prev = Math.max(highs[highs.length - 2], highs[highs.length - 3] || highs[highs.length - 2]);
    const H2 = highs[highs.length - 2]; // second-high
    const L_prev = Math.min(lows[lows.length - 2], lows[lows.length - 3] || lows[lows.length - 2]);
    const gap = H_prev - L_prev;

    if (gap >= 0.10 && currPrice <= H2 && slope < 0 && (volScore > 0 || volTrendInfo.trend === 'accelerating')) {
        swing.type = 'high';
        swing.price = H2;
        swing.spread = H_prev - L_prev;
        swing.score = volScore + 1; // bonus from slope
        swing.tp = H2 - 0.10;
        swing.sl = H2 + 0.25;
    }
}

// --- LONG check ---
if (highs.length >= 2 && lows.length >= 2) {
    const L_prev = Math.min(lows[lows.length - 2], lows[lows.length - 3] || lows[lows.length - 2]);
    const L2 = lows[lows.length - 2]; // second-low
    const H_prev = Math.max(highs[highs.length - 2], highs[highs.length - 3] || highs[highs.length - 2]);
    const gap = H_prev - L_prev;

    if (gap >= 0.10 && currPrice >= L2 && slope > 0 && (volScore > 0 || volTrendInfo.trend === 'accelerating')) {
        swing.type = 'low';
        swing.price = L2;
        swing.spread = H_prev - L_prev;
        swing.score = volScore + 1; // bonus from slope
        swing.tp = L2 + 0.10;
        swing.sl = L2 - 0.25
    }
}

return swing;

}

function markSwingTargets(swing, currentPrice, balance) {
if (!swing || !swing.type) return;

const delta = 0.10; // fixed TP/SL $0.10
const contracts = FULL_BALANCE ? (balance * LEVERAGE) / currentPrice : 1;

// Determine entry, TP, SL
const entry = swing.price;
const tp = swing.type === 'low' ? entry + delta : entry - delta;
const sl = swing.type === 'low' ? entry - delta : entry + delta;

swing.tp = tp;
swing.sl = sl;

console.log(`[TARGETS] Entry: ${entry.toFixed(4)} | TP: ${tp.toFixed(4)} | SL: ${sl.toFixed(4)} | Contracts: ${contracts.toFixed(2)}`);

gb.data.pairLedger.customChartTargets = gb.data.pairLedger.customChartTargets || [];

// Entry mark
gb.data.pairLedger.customChartTargets.push({
    text: `${swing.type.toUpperCase()} Entry @ ${entry.toFixed(4)}`,
    price: entry,
    lineColor:  '#FF0000',
    textColor:  '#FF0000',
    lineStyle: 0,
    lineLength: 15,
    lineWidth: 2,
    bodyTextColor: '#FFFFFF',
    bodyBorderColor: '#000000',
    bodyBackgroundColor: '#FF0000',
    extendLeft: false
});

// TP mark
gb.data.pairLedger.customChartTargets.push({
    text: `TP @ ${tp.toFixed(4)}`,
    price: tp,
    lineColor: '#00FFFF', // cyan
    textColor: '#00FFFF',
    lineStyle: 2,
    lineLength: 15,
    lineWidth: 2,
    bodyBackgroundColor: '#FF0000',
    bodyTextColor: '#FFFFFF',
    bodyBorderColor: '#000000',
    extendLeft: false
});

// SL mark
gb.data.pairLedger.customChartTargets.push({
    text: `SL @ ${sl.toFixed(4)}`,
    price: sl,
    lineColor: '#FFA500', // orange
    textColor: '#FFA500',
    lineStyle: 2,
    lineLength: 15,
    lineWidth: 2,
    bodyBackgroundColor: '#FF0000',
    extendLeft: false,
    bodyTextColor: '#FFFFFF',
    bodyBorderColor: '#000000'
});

}

function evaluateAndExecuteTrade(context = {}) {
    if (activeTrades >= MAX_POSITIONS || hasOpenFuturesPosition()) {
        console.log("⏹️ POSITION LIMIT: Already have active trade");
        return;
    }
    try {
        // POSITION LIMIT CHECK

        const volumeHistory = gb.data.candlesVolume || [];
        if (!volumeHistory || volumeHistory.length < 1) {
            // Not enough data
            return;
        }

        // USE CONSISTENT PERIODS FOR ALL CALCULATIONS
        const analysisPeriod = MICRO_SWING_LOOKBACK;

        // Volume analysis with correct period
        const volTrendInfo = calculateVolumeTrend(volumeHistory, analysisPeriod) || { trend: "insufficient", score: 0 };
        const volumeTrend = volTrendInfo.trend || "insufficient";
        const volumeScore = volTrendInfo.score || 0;

        const prevHigh = context.prevHigh || recentHighs[recentHighs.length - 2] || 0;
        const currHigh = context.currHigh || recentHighs[recentHighs.length - 1] || 0;
        const prevLow = context.prevLow || recentLows[recentLows.length - 2] || 0;
        const currLow = context.currLow || recentLows[recentLows.length - 1] || 0;

        // Basic gap checks using the "2-high/low" rule
        const gapLongSimple = currHigh && prevLow ? (currHigh - prevLow) : 0;
        const gapShortSimple = prevHigh && currLow ? (prevHigh - currLow) : 0;
        const GAP_THRESHOLD = 0.10;

        // USE CONSISTENT MOMENTUM CALCULATION - same as your original
        const recentCloses = gb.data.candlesClose.slice(-MICRO_SWING_LOOKBACK - 1);
        let momentumData = { current: 0, slope: 0 };
        if (recentCloses.length >= 2) momentumData = calculateMomentum(recentCloses);
        const momentumValue = momentumData.current;
        const momentumPercent = (momentumValue * 100);

        // ENHANCED GAP ANALYSIS FUNCTIONS
        function classifyGap(gapSize, priceContext) {
            const levels = {
                'micro': { min: 0.10, max: 0.25 },
                'minor': { min: 0.25, max: 0.50 },
                'major': { min: 0.50, max: 1.00 },
                'breakaway': { min: 1.00, max: Infinity }
            };
            
            for (const [level, range] of Object.entries(levels)) {
                if (gapSize >= range.min && gapSize < range.max) {
                    return level;
                }
            }
            return 'micro';
        }

        function isGapWithTrend(gapSize, currentTrend) {
            // Simple trend detection based on recent price action
            const recentCloses = gb.data.candlesClose?.slice(-10) || [];
            if (recentCloses.length < 5) return true;
            
            const firstHalf = recentCloses.slice(0, 5).reduce((a, b) => a + b, 0) / 5;
            const secondHalf = recentCloses.slice(-5).reduce((a, b) => a + b, 0) / 5;
            const trend = secondHalf > firstHalf ? 'up' : 'down';
            
            return (trend === 'up' && gapSize > 0) || (trend === 'down' && gapSize < 0);
        }

        function calculatePullbackDepth(gapSize, currentPrice) {
            if (!gapSize || gapSize < 0.1) return 0;
            
            const gapTop = Math.max(prevHigh, currHigh);
            const gapBottom = Math.min(prevLow, currLow);
            const gapHeight = gapTop - gapBottom;
            
            if (gapHeight === 0) return 0;
            
            const pullbackFromTop = gapTop - currentPrice;
            return pullbackFromTop / gapHeight;
        }

        function calculateRetracementDepth(gapSize, currentPrice) {
            if (!gapSize || gapSize < 0.1) return 0;
            
            const gapTop = Math.max(prevHigh, currHigh);
            const gapBottom = Math.min(prevLow, currLow);
            const gapHeight = gapTop - gapBottom;
            
            if (gapHeight === 0) return 0;
            
            const retraceFromBottom = currentPrice - gapBottom;
            return retraceFromBottom / gapHeight;
        }

        function isVolumeDecliningOnPullback() {
            if (!gb.data.candlesVolume || gb.data.candlesVolume.length < 5) return false;
            
            const recentVolumes = gb.data.candlesVolume.slice(-5);
            const firstThree = recentVolumes.slice(0, 3).reduce((a, b) => a + b, 0) / 3;
            const lastTwo = recentVolumes.slice(-2).reduce((a, b) => a + b, 0) / 2;
            
            return lastTwo < firstThree * 0.8;
        }

        function isVolumeSpikingOnRetest() {
            if (!gb.data.candlesVolume || gb.data.candlesVolume.length < 3) return false;
            
            const recentVolumes = gb.data.candlesVolume.slice(-3);
            const avgVolume = recentVolumes.reduce((a, b) => a + b, 0) / 3;
            const currentVolume = gb.data.candlesVolume[gb.data.candlesVolume.length - 1] || 0;
            
            return currentVolume > avgVolume * 1.2;
        }

        function isMomentumReversingUp() {
            if (!gb.data.candlesClose || gb.data.candlesClose.length < 6) return false;
            
            const recentCloses = gb.data.candlesClose.slice(-6);
            const firstThree = (recentCloses[2] + recentCloses[1] + recentCloses[0]) / 3;
            const lastThree = (recentCloses[5] + recentCloses[4] + recentCloses[3]) / 3;
            
            return lastThree > firstThree;
        }

        function isMomentumReversingDown() {
            if (!gb.data.candlesClose || gb.data.candlesClose.length < 6) return false;
            
            const recentCloses = gb.data.candlesClose.slice(-6);
            const firstThree = (recentCloses[2] + recentCloses[1] + recentCloses[0]) / 3;
            const lastThree = (recentCloses[5] + recentCloses[4] + recentCloses[3]) / 3;
            
            return lastThree < firstThree;
        }

        function isPriceAtResistance(price) {
            if (!recentHighs || recentHighs.length < 3) return false;
            
            const recentHigh = Math.max(...recentHighs.slice(-3));
            return Math.abs(price - recentHigh) <= 0.05;
        }

        function isPriceAtSupport(price) {
            if (!recentLows || recentLows.length < 3) return false;
            
            const recentLow = Math.min(...recentLows.slice(-3));
            return Math.abs(price - recentLow) <= 0.05;
        }

        function hasBearishDivergence(momentum) {
            // Simple bearish divergence detection
            if (!gb.data.candlesClose || gb.data.candlesClose.length < 10) return false;
            
            const prices = gb.data.candlesClose.slice(-10);
            const highestPrice = Math.max(...prices);
            const recentPrice = prices[prices.length - 1];
            
            // Price making higher highs but momentum declining
            return recentPrice >= highestPrice * 0.98 && momentum < 0;
        }

        function hasBullishDivergence(momentum) {
            // Simple bullish divergence detection
            if (!gb.data.candlesClose || gb.data.candlesClose.length < 10) return false;
            
            const prices = gb.data.candlesClose.slice(-10);
            const lowestPrice = Math.min(...prices);
            const recentPrice = prices[prices.length - 1];
            
            // Price making lower lows but momentum improving
            return recentPrice <= lowestPrice * 1.02 && momentum > -0.02;
        }

        function isVolumeSpikingButPriceStalling() {
            if (!gb.data.candlesVolume || !gb.data.candlesClose || gb.data.candlesVolume.length < 5) return false;
            
            const recentVolumes = gb.data.candlesVolume.slice(-5);
            const recentCloses = gb.data.candlesClose.slice(-5);
            
            const volumeAvg = recentVolumes.reduce((a, b) => a + b, 0) / 5;
            const currentVolume = recentVolumes[4];
            const priceChange = Math.abs(recentCloses[4] - recentCloses[3]);
            
            return currentVolume > volumeAvg * 1.3 && priceChange < 0.05;
        }

        function isVolumeSpikingOnDecline() {
            if (!gb.data.candlesVolume || !gb.data.candlesClose || gb.data.candlesVolume.length < 5) return false;
            
            const recentVolumes = gb.data.candlesVolume.slice(-5);
            const recentCloses = gb.data.candlesClose.slice(-5);
            
            const volumeAvg = recentVolumes.reduce((a, b) => a + b, 0) / 5;
            const currentVolume = recentVolumes[4];
            const priceDeclining = recentCloses[4] < recentCloses[3];
            
            return currentVolume > volumeAvg * 1.4 && priceDeclining;
        }

        function getTimeOfDay() {
            const hour = new Date().getUTCHours();
            if (hour >= 13 && hour <= 17) return 'london_ny_overlap';
            if (hour >= 8 && hour <= 12) return 'london_open';
            if (hour >= 14 && hour <= 21) return 'ny_session';
            return 'other';
        }

        function getCumulativeDelta() {
            // Simplified cumulative delta detection
            if (!gb.data.candlesVolume || !gb.data.candlesClose || !gb.data.candlesOpen) return { showingAbsorption: false };
            
            const recentCloses = gb.data.candlesClose.slice(-3);
            const recentOpens = gb.data.candlesOpen.slice(-3);
            const recentVolumes = gb.data.candlesVolume.slice(-3);
            
            let buyingVolume = 0;
            let sellingVolume = 0;
            
            for (let i = 0; i < recentCloses.length; i++) {
                if (recentCloses[i] > recentOpens[i]) {
                    buyingVolume += recentVolumes[i];
                } else {
                    sellingVolume += recentVolumes[i];
                }
            }
            
            // Absorption: price going down but buying volume increasing
            const isAbsorption = recentCloses[2] > recentCloses[0] && buyingVolume > sellingVolume * 1.2;
            
            return { showingAbsorption: isAbsorption };
        }

        function detectSupremeMoment(gapType, context) {
            if (gapType === 'long') {
                // For SHORTING bullish moves - wait for exhaustion
                return context.gapSize >= 0.50 &&
                       isPriceAtResistance(context.price) &&
                       hasBearishDivergence(context.momentum) &&
                       isVolumeSpikingButPriceStalling() &&
                       (getTimeOfDay() === 'london_ny_overlap' || getTimeOfDay() === 'ny_session');
            } else {
                // For LONGING bearish moves - wait for capitulation
                return context.gapSize >= 0.50 &&
                       isPriceAtSupport(context.price) &&
                       hasBullishDivergence(context.momentum) &&
                       isVolumeSpikingOnDecline() &&
                       getCumulativeDelta().showingAbsorption;
            }
        }

        function shouldEnterLong(gapSize, price) {
            if (gapSize < 0.25) return false;
            
            const pullbackDepth = calculatePullbackDepth(gapSize, price);
            const volumeConfirming = isVolumeDecliningOnPullback();
            const momentumConfirming = isMomentumReversingUp();
            
            return pullbackDepth >= 0.382 && pullbackDepth <= 0.618 && 
                   volumeConfirming && momentumConfirming;
        }

        function shouldEnterShort(gapSize, price) {
            if (gapSize < 0.25) return false;
            
            const retracementDepth = calculateRetracementDepth(gapSize, price);
            const volumeSpike = isVolumeSpikingOnRetest();
            const momentumFailing = isMomentumReversingDown();
            
            return retracementDepth >= 0.382 && retracementDepth <= 0.50 &&
                   volumeSpike && momentumFailing;
        }

        // ENHANCED LOGGING WITH PERIOD INFO
        console.log("==================================================");
        console.log(`📊 ANALYSIS PERIOD: ${analysisPeriod} candles`);
        console.log(`💰 Price: $${(gb.data.price || 0).toFixed(4)}`);
        console.log(`📈 Momentum (${analysisPeriod} period): ${momentumPercent.toFixed(3)}%`);
        console.log(`🔊 Volume Trend: ${volumeTrend} | Score: ${volumeScore} | Volume Momentum: ${volTrendInfo.momentum ? (volTrendInfo.momentum * 100).toFixed(1) : 0}%`);
        console.log(`📏 Gaps - Long: $${gapLongSimple.toFixed(4)} | Short: $${gapShortSimple.toFixed(4)} | Threshold: $${GAP_THRESHOLD}`);

        // ENHANCED TRADE DECISION LOGIC WITH SUPREME MOMENT DETECTION
        let swingType = null;
        const gapClassification = classifyGap(Math.max(gapLongSimple, gapShortSimple));

        console.log(`🔍 Gap Classification: ${gapClassification.toUpperCase()}`);

        // Only trade quality gaps (ignore micro gaps)
        if (gapClassification === 'micro') {
            console.log("❌ Ignoring micro gap - too small for quality trade");
            console.log("==================================================");
            return;
        }

        // Enhanced entry logic with supreme moment detection
        if (gapLongSimple > gapShortSimple) {
            // Bullish gap scenario
            console.log(`📈 Bullish Gap Detected: $${gapLongSimple.toFixed(4)}`);
            
            // Option 1: Supreme short at exhaustion
            if (detectSupremeMoment('short', {
                gapSize: gapLongSimple,
                price: gb.data.price,
                momentum: momentumValue,
                volume: volumeScore
            })) {
                swingType = 'long';
                console.log("🎯 SUPREME SHORT: Bull exhaustion detected at resistance");
            }
            // Option 2: Quality long on pullback
            else if (shouldEnterLong(gapLongSimple, gb.data.price)) {
                swingType = 'short';
                console.log("🎯 QUALITY LONG: Pullback entry with confirmation");
            }
        } else {
            // Bearish gap scenario
            console.log(`📉 Bearish Gap Detected: $${gapShortSimple.toFixed(4)}`);
            
            // Option 1: Supreme long at capitulation
            if (detectSupremeMoment('long', {
                gapSize: gapShortSimple,
                price: gb.data.price,
                momentum: momentumValue,
                volume: volumeScore
            })) {
                swingType = 'short';
                console.log("🎯 SUPREME LONG: Bear capitulation detected at support");
            }
            // Option 2: Quality short on retest
            else if (shouldEnterShort(gapShortSimple, gb.data.price)) {
                swingType = 'long';
                console.log("🎯 QUALITY SHORT: Retest entry with confirmation");
            }
        }

        if (!swingType) {
            console.log("⏳ No supreme moment detected - waiting for better setup");
            console.log("==================================================");
            return;
        }

        // FINAL EXECUTION
        const direction = swingType.toUpperCase();
        const TAKE_PROFIT = 0.3;
        const STOP_LOSS = 0.25;
        const entry = gb.data.price || (gb.data.candlesClose && gb.data.candlesClose.slice(-1)[0]) || 0;
        const target = swingType === 'long' ? entry + TAKE_PROFIT : entry - TAKE_PROFIT;
        const stop = swingType === 'long' ? entry - STOP_LOSS : entry + STOP_LOSS;

        console.log(`🚀 EXECUTING ${direction} TRADE`);
        console.log(`🎯 Analysis Period: ${analysisPeriod}c | Momentum: ${momentumPercent.toFixed(3)}% | Volume Score: ${volumeScore}`);
        console.log(`💰 Entry: $${entry.toFixed(4)} | TP: $${target.toFixed(4)} | SL: $${stop.toFixed(4)}`);

        placeTrade({
            type: swingType,
            entryPrice: entry,
            targetPrice: target,
            stopPrice: stop,
            confidence: 1 + (volumeScore || 0),
            volumeTrend: volumeTrend,
            analysisPeriod: analysisPeriod,
            momentumValue: momentumValue,
            gapClassification: gapClassification,
            supremeMoment: true
        });

        console.log("==================================================");

    } catch (err) {
        console.log(`❌ Error in evaluateAndExecuteTrade: ${err.message}`);
    }
}

function trackVolumeTrend(newVolume) {
recentVolumes.push(newVolume);
if (recentVolumes.length > 9) recentVolumes.shift();
if (recentVolumes.length < 3) return {trend: 'insufficient', direction: null};
const slice = recentVolumes.slice(-3);
if (slice[0] < slice[1] && slice[1] < slice[2]) return {trend: 'accelerating', direction: 'up'};
if (slice[0] > slice[1] && slice[1] > slice[2]) return {trend: 'fading', direction: 'down'};
if ((slice[0] <= slice[1] && slice[1] >= slice[2]) || (slice[0] >= slice[1] && slice[1] <= slice[2])) return {trend: 'holding', direction: null};
return {trend: 'mixed', direction: null};
}

// ==================== CORRECTED MOMENTUM CALCULATION ====================

function calculateMomentum(closes, period = MICRO_SWING_LOOKBACK) {
const len = closes.length;
if (len < period + 1) return { current: 0, slope: 0 };

// Current momentum: price change over the micro-swing lookback period
const current = closes[len - 1];
const previous = closes[len - 1 - period] || closes[0];
const momentum = (current - previous) / (previous || 1);

// Slope: shorter-term momentum for early detection (2-period)
const slopePeriod = Math.min(2, period);
const slopeCurrent = closes[len - 1];
const slopePrevious = closes[len - 1 - slopePeriod] || closes[0];
const slope = (slopeCurrent - slopePrevious) / (slopePrevious || 1);

return {
    current: momentum,
    slope: slope,
    period: period
};

}

// ==================== CORRECTED VOLUME TREND CALCULATION ====================

function calculateVolumeTrend(volumeHistory, lookback = MICRO_SWING_LOOKBACK) {
if (!volumeHistory || volumeHistory.length < lookback) {
return { trend: "insufficient", score: 0, direction: null };
}

// Use the same lookback as price analysis for consistency
const recentVolumes = volumeHistory.slice(-lookback);

// Calculate volume momentum (rate of change)
const currentVolume = recentVolumes[recentVolumes.length - 1];
const previousVolume = recentVolumes[0] || currentVolume;
const volumeMomentum = (currentVolume - previousVolume) / (previousVolume || 1);

// Check volume trend (accelerating, fading, holding)
let trend = "holding";
let direction = null;

if (recentVolumes.length >= 3) {
    const lastThree = recentVolumes.slice(-3);
    if (lastThree[0] < lastThree[1] && lastThree[1] < lastThree[2]) {
        trend = "accelerating";
        direction = "up";
    } else if (lastThree[0] > lastThree[1] && lastThree[1] > lastThree[2]) {
        trend = "fading";
        direction = "down";
    } else if ((lastThree[0] <= lastThree[1] && lastThree[1] >= lastThree[2]) || 
               (lastThree[0] >= lastThree[1] && lastThree[1] <= lastThree[2])) {
        trend = "holding";
    } else {
        trend = "mixed";
    }
}

// Volume score based on momentum and trend
let score = 0;
if (Math.abs(volumeMomentum) > 0.5) score = 3;      // Strong momentum
else if (Math.abs(volumeMomentum) > 0.2) score = 2; // Medium momentum  
else if (Math.abs(volumeMomentum) > 0.1) score = 1; // Weak momentum

// Bonus for accelerating volume
if (trend === "accelerating") score += 1;

return {
    trend: trend,
    score: Math.min(4, score), // Cap at 4
    direction: direction,
    momentum: volumeMomentum,
    currentVolume: currentVolume,
    lookback: lookback
};

}

// ==================== CORRECTED VOLUME SCORE ====================

function getVolumeScore(volume) {
// Use dynamic thresholds based on recent volume history
if (!gb.data.candlesVolume || gb.data.candlesVolume.length < 10) {
// Fallback to static thresholds if no volume history
if (volume >= 50000) return 3;
if (volume >= 30000) return 2;
if (volume >= 15000) return 1;
return 0;
}

// Calculate dynamic thresholds based on recent average volume
const recentVolumes = gb.data.candlesVolume.slice(-20); // Last 20 periods
const avgVolume = recentVolumes.reduce((sum, vol) => sum + vol, 0) / recentVolumes.length;

// Score based on volume relative to average
if (volume >= avgVolume * 2.0) return 3;    // Very high volume (200%+ of average)
if (volume >= avgVolume * 1.5) return 2;    // High volume (150%+ of average)
if (volume >= avgVolume * 1.2) return 1;    // Above average volume (120%+)

return 0; // Below threshold

}

// ==================== SLOPE CALCULATION ====================

function calculateSlope(closes, lookback = MICRO_SWING_LOOKBACK) {
if (!closes || closes.length < lookback) return 0;

const len = closes.length;
const startIndex = Math.max(0, len - lookback);
const startPrice = closes[startIndex] || closes[0];
const endPrice = closes[len - 1];

// Slope as percent change over the lookback period
return (endPrice - startPrice) / (startPrice || 1);

}

// ==================== EMA CALC ====================
function computeEMAFromArray(array, period) {
if (!array || array.length === 0) return 0;
let ema = array[0];
const k = 2 / (period + 1);
for (let i = 1; i < array.length; i++) {
ema = array[i] * k + ema * (1 - k);
}
return ema;
}

// ==================== VOLUME RATIO ====================
function calculateVolumeRatio(volumes) {
const len = volumes.length;
if (len < 2) return 1;
return volumes[len - 1] / (volumes[len - 2] || 1);
}

function detectMicroSwingAndScore(candle, price, volume) {
// Initialize arrays
if (!gb.data.recentHighs) gb.data.recentHighs = [];
if (!gb.data.recentLows) gb.data.recentLows = [];
if (!gb.data.recentVolumes) gb.data.recentVolumes = [];

const recentHighsLocal = gb.data.recentHighs;
const recentLowsLocal = gb.data.recentLows;
const recentVolumesLocal = gb.data.recentVolumes;

// Current candle values
const currentHigh = candle.high || candle.h || price;
const currentLow = candle.low || candle.l || price;
const currentVolume = volume || candle.volume || candle.v || 0;

// --- SYNC ARRAYS ---
recentHighsLocal.push(currentHigh);
if (recentHighsLocal.length > MAX_RECENT) recentHighsLocal.shift();

recentLowsLocal.push(currentLow);
if (recentLowsLocal.length > MAX_RECENT) recentLowsLocal.shift();

recentVolumesLocal.push(currentVolume);
if (recentVolumesLocal.length > 9) recentVolumesLocal.shift();

// --- PREV/CUR H/L ---
const prev2High = recentHighsLocal[recentHighsLocal.length - 3] || 0;
const prevHigh = recentHighsLocal[recentHighsLocal.length - 2] || 0;
const currHigh = recentHighsLocal[recentHighsLocal.length - 1] || 0;

const prev2Low = recentLowsLocal[recentLowsLocal.length - 3] || 0;
const prevLow = recentLowsLocal[recentLowsLocal.length - 2] || 0;
const currLow = recentLowsLocal[recentLowsLocal.length - 1] || 0;

// --- GAP VALIDATION using 2-high/low as requested ---
const fullPrevGap = currHigh - prevLow;
const gapValid = {
    long: fullPrevGap >= 0.1,
    short: fullPrevGap >= 0.1
};

// --- SEQUENCE VALIDATION (still calculated for diagnostics but NOT required for entry) ---
const sequenceValid = {
    long: (recentLowsLocal.length >= MICRO_SWING_LOOKBACK && prev2Low > prevLow && prevLow > currLow) && gapValid.long,
    short: (recentHighsLocal.length >= MICRO_SWING_LOOKBACK && prev2High < prevHigh && prevHigh < currHigh) && gapValid.short
};

console.log("gapValidLong: " + gapValid.long + ", gapValidShort: " + gapValid.short);
return {
    prev2High, prevHigh, currHigh,
    prev2Low, prevLow, currLow,
     gapValid,
    recentHighs: recentHighsLocal, recentLows: recentLowsLocal, recentVolumes: recentVolumesLocal,
    sequenceValid
};

}

function getHyperliquidBalance() {
try {
console.log("💰 USING MANUAL USD BALANCE: $8.20");

    return { 
        available: 8.20, // Your actual balance
        total: 8.20, 
        collateral: 8.20,
        withdrawable: 8.20
    };

} catch (e) {
    console.log("❌ Balance detection error: " + e.message);
    return { 
        available: 8.20,
        total: 8.20, 
        collateral: 8.20,
        withdrawable: 8.20
    };
}

}

async function getCurrentMargin() {
try {
const balance = getHyperliquidBalance();
return balance.available;
} catch (e) {
console.log("❌ Margin check failed: " + e.message);
return 0;
}
}

// ===============================================================
// LIVE TRADE MANAGEMENT SYSTEM — WITH AUTO TP/SL CONTROL
// ===============================================================

let TRADECHECKINTERVAL = 1000; // check every 1s

// ==================== WORKING ORDER SYSTEM FROM YOUR OTHER STRATEGY ====================

class FuturesOrderManager {
constructor() {
this.orderAttempts = 0;
this.maxOrderAttempts = 3;
}

async openPosition(side, entryPrice, contractQuantity) {
    try {
        console.log("🚀 ATTEMPTING " + side.toUpperCase() + " MARKET ORDER");
        console.log("   Price: $" + entryPrice.toFixed(6));
        console.log("   Contracts: " + contractQuantity.toFixed(6));

        let order = null;

        if (side === 'long') {
            try {
                console.log("   🔄 Calling: buyMarket");
                order = await gb.method.buyMarket(contractQuantity, gb.data.pairName);
                console.log("   ✅ buyMarket completed");
            } catch (e) {
                console.log("   ❌ buyMarket error: " + e.message);
                throw e;
            }
        } else {
            try {
                console.log("   🔄 Calling: sellMarket");
                order = await gb.method.sellMarket(contractQuantity, gb.data.pairName);
                console.log("   ✅ sellMarket completed");
            } catch (e) {
                console.log("   ❌ sellMarket error: " + e.message);
                throw e;
            }
        }

        // GET ACTUAL FILL PRICE FROM ORDER RESPONSE
        let actualFillPrice = entryPrice; // fallback

        if (order) {
            // Try different possible price fields from order response
            if (order.price) {
                actualFillPrice = order.price;
            } else if (order.average) {
                actualFillPrice = order.average;
            } else if (order.lastTradeTimestamp) {
                // If we have trade data, use it
                actualFillPrice = order.price || entryPrice;
            }

            console.log("💰 ORDER FILLED - Actual Price: $" + actualFillPrice.toFixed(6));

            // Debug: Show all order fields to see what's available
            console.log("📋 ORDER RESPONSE FIELDS:", Object.keys(order).join(', '));
            if (order.price) console.log("   order.price: $" + order.price);
            if (order.average) console.log("   order.average: $" + order.average);
            if (order.cost) console.log("   order.cost: $" + order.cost);
            if (order.filled) console.log("   order.filled: " + order.filled);
        } else {
            console.log("⚠️ Order returned null - checking position anyway");
            await new Promise(resolve => setTimeout(resolve, 2000));

            const hasPosition = gb.data.currentQty && Math.abs(gb.data.currentQty) > 0;
            if (hasPosition) {
                console.log("   🎉 POSITION OPENED (despite null order)");
                // Try to get price from exchange data
                const currentPrice = gb.data.bid || gb.data.ask || gb.data.lastPrice || 0;
                actualFillPrice = side === 'long' ? currentPrice * 1.001 : currentPrice * 0.999;
                order = { id: Date.now().toString(), status: 'filled', filled: contractQuantity, price: actualFillPrice };
            } else {
                throw new Error('Order failed - no position opened');
            }
        }

        console.log("✅ " + side.toUpperCase() + " ORDER COMPLETED @ $" + actualFillPrice.toFixed(6));

        // RETURN ORDER WITH ACTUAL FILL PRICE
        return this.createVerifiedOrder(side, contractQuantity, actualFillPrice, gb.data.pairName, order);

    } catch (error) {
        console.log("❌ " + side.toUpperCase() + " FAILED: " + error.message);
        throw error;
    }
}

async closePosition(side, contracts, currentPrice) {
    try {
        console.log("🔒 CLOSING " + side.toUpperCase() + " POSITION");
        console.log("   Contracts: " + contracts.toFixed(6));
        console.log("   Price: $" + currentPrice.toFixed(6));

        let order = null;

        // FIX: Use the OPPOSITE side to close, not the same side
        if (side === 'long') {
            // To close LONG: SELL the same contracts
            console.log('   Closing LONG with SELL order');
            order = await gb.method.sellMarket(contracts, gb.data.pairName);
        } else if (side === 'short') {
            // To close SHORT: BUY the same contracts  
            console.log('   Closing SHORT with BUY order');
            order = await gb.method.buyMarket(contracts, gb.data.pairName);
        }

        console.log('✅ Close order placed successfully');
        return { success: true, closedAt: currentPrice, order: order };

    } catch (error) {
        console.log("❌ CLOSE POSITION FAILED:", error.message);
        throw error;
    }
}

createVerifiedOrder(side, contracts, actualFillPrice, symbol, originalResult) {
    return {
        id: originalResult.id || Date.now().toString(),
        symbol: symbol,
        side: side,
        contracts: contracts,
        price: actualFillPrice, // ACTUAL FILL PRICE, not estimated
        status: 'filled',
        simulated: false,
        originalResult: originalResult,
        timestamp: Date.now()
    };
}

}

// ==================== FIXED PLACE TRADE FUNCTION FOR MICRO-SWING ====================

const futuresOrderManager = new FuturesOrderManager();

function hasOpenFuturesPosition() {
// Return true if our internal tracking says there's an open position
if (currentPosition && currentPosition.isOpen) return true;

// Honor a forced ignore state (so we don't reopen while ignoring exchange)
if (stratStore && stratStore.ignoreExchangePosition && Date.now() < (stratStore.ignoreUntil || 0)) {
    return true;
}

// No tracked open position
return false;

}

// ==================== ENHANCED POSITION RESET COMMAND ====================

function forcePositionReset() {
console.log("🚨 FORCE POSITION RESET - IGNORING EXCHANGE DATA");

// Reset all tracking
activeTrades = 0;
currentPosition = null;

// Force ignore exchange position data for 10 minutes
stratStore.ignoreExchangePosition = true;
stratStore.ignoreUntil = Date.now() + 600000;

console.log("✅ Position tracking reset - will ignore exchange data for 10 minutes");
console.log("🎯 Ready for new trades");

}

// ==================== UPDATED CAN PLACE TRADE ====================

function canPlaceTrade(side) {
// Check our internal tracking first
if (!hasOpenFuturesPosition()) {
return true;
}
if (activeTrades < MAX_POSITIONS) {
return true;
}

// Check our position tracking
if (currentPosition && currentPosition.isOpen) {
    console.log("⏹️ BLOCKED: Strategy tracking shows open position");
    return false;
}

// IGNORE exchange position data if forced
if (stratStore.ignoreExchangePosition && Date.now() < stratStore.ignoreUntil) {
    return false; // Allow trades despite exchange ghost position
}
console.log(`⏹️ BLOCKED: Maximum ${MAX_POSITIONS} trade(s) active`);

return false;

}

// ==================== COMPLETE PLACE TRADE FUNCTION ====================
function placeTrade(tradeData) {
if (hasOpenFuturesPosition()){return;}
try {
const { type, entryPrice, targetPrice, stopPrice, confidence } = tradeData;

    // FINAL POSITION CHECK BEFORE EXECUTION
    if (!canPlaceTrade(type)) {
        console.log(`⏹️ FINAL BLOCK: ${type.toUpperCase()} trade blocked by position limits`);
        return false;
    }

    // Check cooldown
    const now = Date.now();
    if (now - lastTradeTime < TRADE_COOLDOWN_MS) {
        console.log("⏳ Trade cooldown active, skipping");
        return false;
    }

    // POSITION SIZING CALCULATION
    let totalUsdPosition, requiredMargin, usdBalanceUsed;
    const availableBalance = 8.20; // Your actual USD balance

    switch (POSITION_SIZING.mode) {
        case "fixed":
            totalUsdPosition = POSITION_SIZING.fixedAmount;
            requiredMargin = POSITION_SIZING.fixedAmount / Math.min(POSITION_SIZING.maxLeverage, LEVERAGE);
            usdBalanceUsed = requiredMargin;
            break;

        case "percentage":
            const positionValue = availableBalance * POSITION_SIZING.percentage * Math.min(POSITION_SIZING.maxLeverage, LEVERAGE);
            totalUsdPosition = positionValue;
            requiredMargin = availableBalance * POSITION_SIZING.percentage;
            usdBalanceUsed = requiredMargin;
            break;

        case "allin":
        default:
            totalUsdPosition = availableBalance * Math.min(POSITION_SIZING.maxLeverage, LEVERAGE);
            requiredMargin = availableBalance;
            usdBalanceUsed = availableBalance;
            break;
    }

    // Calculate contract quantity
    const solContracts = totalUsdPosition / entryPrice;
    const safeSolQty = parseFloat(solContracts.toFixed(6));

    console.log(`🚀 EXECUTING ${type.toUpperCase()} TRADE`);
    console.log(`📊 Entry: ${entryPrice.toFixed(4)} | TP: ${targetPrice.toFixed(4)} | SL: ${stopPrice.toFixed(4)}`);
    console.log(`💰 Position Size: $${totalUsdPosition.toFixed(2)} | Contracts: ${safeSolQty.toFixed(6)} SOL`);
    console.log(`⚙️  Mode: ${POSITION_SIZING.mode} | Leverage: ${Math.min(POSITION_SIZING.maxLeverage, LEVERAGE)}x`);
    console.log(`💳 Margin Used: $${usdBalanceUsed.toFixed(2)} / $${availableBalance.toFixed(2)}`);

    // Validate minimum position size
    if (totalUsdPosition < 10) {
        console.log("❌ Position too small: $" + totalUsdPosition.toFixed(2) + " < $10 minimum");
        return false;
    }

    // Use the working order system from your other strategy
    let orderResult;
    try {
        orderResult = futuresOrderManager.openPosition(type, entryPrice, safeSolQty);
    } catch (error) {
        console.log("❌ Order placement failed:", error.message);
        // If exchange shows position after failure, try to recover
        if (gb.data.currentQty && Math.abs(gb.data.currentQty) > 0) {
            const fallbackPrice = gb.data.price || gb.data.bid || gb.data.ask || entryPrice;
            orderResult = futuresOrderManager.createVerifiedOrder(type, safeSolQty, fallbackPrice, gb.data.pairName, { id: Date.now().toString(), status: 'filled', price: fallbackPrice });
            console.log("⚠️ Recovered order from exchange state (fallback).");
        } else {
            return false;
        }
    }

    // If driver returned no order but exchange position exists, synthesize one
    if ((!orderResult || orderResult.status !== 'filled') && gb.data.currentQty && Math.abs(gb.data.currentQty) > 0) {
        const fallbackPrice = gb.data.price || gb.data.bid || gb.data.ask || entryPrice;
        orderResult = futuresOrderManager.createVerifiedOrder(type, safeSolQty, fallbackPrice, gb.data.pairName, { id: Date.now().toString(), status: 'filled', price: fallbackPrice });
        console.log("⚠️ Synthesized filled order based on exchange position.");
    }

    // Now check if we have a valid filled order
    if (orderResult && orderResult.status === 'filled') {
    // Check if order was successful
    console.log(`✅ ${type.toUpperCase()} order submitted successfully`);
        console.log(`📦 Order result:`, orderResult);

        // UPDATE TRADE COUNTING
        lastTradeTime = now;
        activeTrades += 1;

        // Update current position
        currentPosition = {
            type: type,
            side: type,
            entry: orderResult.price, // Use ACTUAL fill price from order
            tp: targetPrice,
            sl: stopPrice,
            qty: safeSolQty,
            positionSize: totalUsdPosition,
            marginUsed: usdBalanceUsed,
            isOpen: true,
            openedAt: new Date().toLocaleTimeString()
        };

        console.log(`🎯 ACTIVE TRADES: ${activeTrades}/${MAX_POSITIONS}`);

        // CLEAR OLD MARKS THEN ADD CHART MARKS FOR TP/SL
        clearChartMarks();
        markTradeLevels(currentPosition.entry, currentPosition.tp, currentPosition.sl, currentPosition.type);

        return true;
    } else {
        console.log("❌ Order submission failed - no result returned");
        return false;
    }

} catch (err) {
    console.log("❌ Order submission failed:", err.message);
    return false;
}

}

function markTradeLevels(entry, tp, sl, side) {
    try {
        console.log("🎯 PLACING CHART MARKS FOR TP/SL LEVELS");
        
        // Only mark if we have an internal open tracked position
        if (!currentPosition || !currentPosition.isOpen) {
            console.log("⚠️ markTradeLevels called but no open position tracked, skipping marks");
            return false;
        }

        // Clear previous trade marks but preserve high/low marks
        const existingMarks = gb.data.pairLedger.customChartTargets || [];
        const preservedMarks = existingMarks.filter(mark => 
            mark.text?.includes('High #') || 
            mark.text?.includes('Low #')
        );

        const tradeMarks = [];

        // Entry mark
        tradeMarks.push({
            text: `${side.toUpperCase()} Entry @ ${entry.toFixed(4)}`,
            price: entry,
            lineColor: side === 'long' ? '#00FF00' : '#FF0000',
            textColor: side === 'long' ? '#00FF00' : '#FF0000',
            lineStyle: 0,
            lineLength: 15,
            lineWidth: 2,
            bodyTextColor: '#FFFFFF',
            bodyBorderColor: '#000000',
            bodyBackgroundColor: side === 'long' ? '#00FF00' : '#FF0000',
            extendLeft: false
        });

        // Take Profit mark
        tradeMarks.push({
            text: `TP @ ${tp.toFixed(4)}`,
            price: tp,
            lineColor: '#00FFFF',
            textColor: '#00FFFF',
            lineStyle: 2,
            lineLength: 15,
            lineWidth: 2,
            bodyBackgroundColor: '#FF0000',
            bodyTextColor: '#FFFFFF',
            bodyBorderColor: '#000000',
            extendLeft: false
        });

        // Stop Loss mark
        tradeMarks.push({
            text: `SL @ ${sl.toFixed(4)}`,
            price: sl,
            lineColor: '#FFA500',
            textColor: '#FFA500',
            lineStyle: 2,
            lineLength: 15,
            lineWidth: 2,
            bodyBackgroundColor: '#FF0000',
            extendLeft: false,
            bodyTextColor: '#FFFFFF',
            bodyBorderColor: '#000000'
        });

        // Combine preserved high/low marks with new trade marks
        gb.data.pairLedger.customChartTargets = [...preservedMarks, ...tradeMarks];

        console.log("✅ Chart marks placed for Entry, TP, and SL levels");
        return true;
    } catch (err) {
        console.log("❌ Error placing chart marks:", err.message);
        return false;
    }
}

// ==================== UPDATED POSITION MANAGEMENT WITH TP/SL ====================

function manageFuturesPositionSimple(currentPrice) {
if (!currentPosition || !currentPosition.isOpen) return;

const { type, entry, tp, sl, qty } = currentPosition;

// Check TP/SL
if (type === 'long') {
    if (currentPrice >= tp) {
        console.log(`🎯 TAKE PROFIT reached @ ${currentPrice.toFixed(4)} — closing LONG.`);
        console.log(`💰 Profit: $${(currentPrice - entry).toFixed(4)} per contract`);
        closeFuturesPosition(currentPrice);
    } else if (currentPrice <= sl) {
        console.log(`🛑 STOP LOSS triggered @ ${currentPrice.toFixed(4)} — closing LONG.`);
        console.log(`💸 Loss: $${(entry - currentPrice).toFixed(4)} per contract`);
        closeFuturesPosition(currentPrice);
    } else {
        // Show current P&L
        const pnl = currentPrice - entry;
        const pnlPercent = (pnl / entry * 100).toFixed(2);
        if (Math.abs(pnl) >= 0.01) { // Only log significant moves
            console.log(`📊 LONG P&L: $${pnl.toFixed(4)} (${pnlPercent}%) | TP: $${tp.toFixed(4)} | SL: $${sl.toFixed(4)}`);
        }
        // redrawn marks
        updateTradeMarks();
    }
} else if (type === 'short') {
    if (currentPrice <= tp) {
        console.log(`🎯 TAKE PROFIT reached @ ${currentPrice.toFixed(4)} — closing SHORT.`);
        console.log(`💰 Profit: $${(entry - currentPrice).toFixed(4)} per contract`);
        closeFuturesPosition(currentPrice);
    } else if (currentPrice >= sl) {
        console.log(`🛑 STOP LOSS triggered @ ${currentPrice.toFixed(4)} — closing SHORT.`);
        console.log(`💸 Loss: $${(currentPrice - entry).toFixed(4)} per contract`);
        closeFuturesPosition(currentPrice);
    } else {
        // Show current P&L
        const pnl = entry - currentPrice;
        const pnlPercent = (pnl / entry * 100).toFixed(2);
        if (Math.abs(pnl) >= 0.01) { // Only log significant moves
            console.log(`📊 SHORT P&L: $${pnl.toFixed(4)} (${pnlPercent}%) | TP: $${tp.toFixed(4)} | SL: $${sl.toFixed(4)}`);
        }

        updateTradeMarks();
    }
}

}

// ==================== UPDATED CLOSE POSITION FUNCTION ====================

function closeFuturesPosition(currentPrice) {
try {
if (!currentPosition || !currentPosition.isOpen) return;

    const side = currentPosition.type;
    const contracts = currentPosition.qty;

    console.log("🔒 CLOSING " + side.toUpperCase() + " POSITION");
    console.log("   Contracts: " + contracts.toFixed(6));
    console.log("   Price: $" + currentPrice.toFixed(6));

    const result = futuresOrderManager.closePosition(side, contracts, currentPrice);

    if (result && result.success) {
        console.log("✅ POSITION CLOSED SUCCESSFULLY at " + currentPrice.toFixed(6));

        // UPDATE TRADE TRACKING
        activeTrades = Math.max(0, activeTrades - 1);
        console.log(`🔄 POSITION CLOSED | Active Trades: ${activeTrades}/${MAX_POSITIONS}`);

        // CLEAR CHART MARKS
        clearChartMarks();

        currentPosition.isOpen = false;
        currentPosition = null;
    }

} catch (error) {
    console.log('[CLOSE FUTURES POSITION ERROR]', error.message);
}

}

// ==================== CLEAR CHART MARKS ====================

function clearChartMarks() {
    try {
        // Only clear trade-related marks, preserve high/low marks
        const existingMarks = gb.data.pairLedger.customChartTargets || [];
        const preservedMarks = existingMarks.filter(mark => 
            mark.text?.includes('High #') || 
            mark.text?.includes('Low #')
        );
        
        gb.data.pairLedger.customChartTargets = preservedMarks;
        console.log("🗑️ Trade marks cleared (highs/lows preserved)");
    } catch (err) {
        console.log("❌ Error clearing chart marks:", err.message);
    }
}




// ==================== MANUAL MARK UPDATE COMMAND ====================

function updateTradeMarks() {
if (!currentPosition || !currentPosition.isOpen) {
console.log("❌ No active position to mark");
return;
}

markTradeLevels(currentPosition.entry, currentPosition.tp, currentPosition.sl, currentPosition.type);
console.log("🔄 Trade marks updated");

}

// ==================== REPLACE YOUR EXISTING PLACE TRADE FUNCTION ====================
// Remove your old placeTrade function and replace it with this one

function startPositionWatcher() {
if (!currentPosition || !currentPosition.isOpen) return;

console.log(`👁️ Monitoring active ${currentPosition.side.toUpperCase()} position...`);

const watcher = setInterval(() => {
    const livePrice = (gb.data.ticker && (gb.data.ticker.last || gb.data.ticker.price)) || gb.data.price || null;
    if (!livePrice || !currentPosition || !currentPosition.isOpen) {
        clearInterval(watcher);
        return;
    }

    const { side, tp, sl, entry, qty } = currentPosition;

    // --- LONG Position checks ---
    if (side === "long") {
        if (livePrice >= tp) {
            console.log(`🎯 TAKE PROFIT reached @ ${livePrice.toFixed(2)} — closing LONG.`);
            if (gb.method && gb.method.sellMarket) {
                gb.method.sellMarket(qty, gb.data.pairName).catch(e => console.log("Close sell error:", e.message));
            }
            closePosition("TP hit");
            clearInterval(watcher);
        } else if (livePrice <= sl) {
            console.log(`🛑 STOP LOSS triggered @ ${livePrice.toFixed(2)} — closing LONG.`);
            if (gb.method && gb.method.sellMarket) {
                gb.method.sellMarket(qty, gb.data.pairName).catch(e => console.log("Close sell error:", e.message));
            }
            closePosition("SL hit");
            clearInterval(watcher);
        }
    }

    // --- SHORT Position checks ---
    else if (side === "short") {
        if (livePrice <= tp) {
            console.log(`🎯 TAKE PROFIT reached @ ${livePrice.toFixed(2)} — closing SHORT.`);
            if (gb.method && gb.method.buyMarket) {
                gb.method.buyMarket(qty, gb.data.pairName).catch(e => console.log("Close buy error:", e.message));
            }
            closePosition("TP hit");
            clearInterval(watcher);
        } else if (livePrice >= sl) {
            console.log(`🛑 STOP LOSS triggered @ ${livePrice.toFixed(2)} — closing SHORT.`);
            if (gb.method && gb.method.buyMarket) {
                gb.method.buyMarket(qty, gb.data.pairName).catch(e => console.log("Close buy error:", e.message));
            }
            closePosition("SL hit");
            clearInterval(watcher);
        }
    }

}, TRADE_CHECK_INTERVAL);

}

function closePosition(reason) {
if (!currentPosition) return;
console.log("================================================");
console.log(`🔻 Closing ${currentPosition.side ? currentPosition.side.toUpperCase() : currentPosition.type.toUpperCase()} position — ${reason}`);
console.log(`Entry: ${currentPosition.entry} | Exit time: ${new Date().toLocaleTimeString()}`);
console.log("================================================");
currentPosition.isOpen = false;
currentPosition = null;
}
// ==================== TRADE MARKING ====================
function markTrade(price, side) {

const label = side === 'long' ? `LONG Entry` : `SHORT Entry`;
const color = side === 'long' ? '#00FF00' : '#FF0000';
const symbol = side === 'long' ? '▲' : '▼';
console.log(`[MARK] ${symbol} ${label} at ${price.toFixed(4)}`);
gb.data.pairLedger.customChartTargets = gb.data.pairLedger.customChartTargets || [];
gb.data.pairLedger.customChartTargets.push({
    text: `${label} @ ${price.toFixed(4)}`,
    price: price,
    lineColor: color,
    textColor: color,
    lineStyle: 0,
    lineLength: 15,
    lineWidth: 2,
    bodyTextColor: '#0000FF',
    bodyBorderColor: '#000000',
    bodyBackgroundColor: '#FF0000',
    extendLeft: false
});

}

// Check if TP or SL has been hit
function monitorTrade(currentPrice) {
if (!currentPosition) return;

const { side, tp, sl, entry } = currentPosition;

if (side === "long") {
    if (currentPrice >= tp) {
        closeTrade("✅ Take Profit hit", currentPrice);
    } else if (currentPrice <= sl) {
        closeTrade("❌ Stop Loss hit", currentPrice);
    }
} else if (side === "short") {
    if (currentPrice <= tp) {
        closeTrade("✅ Take Profit hit", currentPrice);
    } else if (currentPrice >= sl) {
        closeTrade("❌ Stop Loss hit", currentPrice);
    }
}

}

// Close the current position
function closeTrade(reason, exitPrice) {
if (!currentPosition) return;

const pnl = (currentPosition.side === "long")
    ? exitPrice - currentPosition.entry
    : currentPosition.entry - exitPrice;

console.log("==================================================");
console.log(`💥 CLOSING ${currentPosition.side.toUpperCase()} TRADE`);
console.log(`Exit: ${exitPrice.toFixed(2)} | PnL: ${pnl.toFixed(2)} | ${reason}`);
console.log(`Opened: ${currentPosition.openedAt} | Closed: ${new Date().toLocaleTimeString()}`);
console.log("==================================================");

currentPosition = null;

}

function trackHighsLowsArray(highs, lows) {
    try {
        // DON'T SHOW HIGHS/LOWS IF WE HAVE AN ACTIVE POSITION
        if (hasOpenFuturesPosition() || (currentPosition && currentPosition.isOpen)) {
            return; // Skip high/low marking during active position
        }

        const latestHigh = highs[highs.length - 1];
        const latestLow = lows[lows.length - 1];

        // fallback if MAX_RECENT not defined
        const MR = (typeof MAX_RECENT !== 'undefined') ? MAX_RECENT : 3;

        if (recentHighs.length === 0 || latestHigh > recentHighs[recentHighs.length - 1]) {
            recentHighs.push(latestHigh);
            if (recentHighs.length > MR) recentHighs.shift();
        }

        if (recentLows.length === 0 || latestLow < recentLows[recentLows.length - 1]) {
            recentLows.push(latestLow);
            if (recentLows.length > MR) recentLows.shift();
        }

        const chartTargets = [];
        const VR = (typeof VISUAL_RECENT !== 'undefined') ? VISUAL_RECENT : 1;

        // Only add high/low marks - don't clear existing TP/SL marks
        recentHighs.slice(-VR).forEach((h, i) => {
            chartTargets.push({
                text: `High #${i + 1} (${h.toFixed(4)})`,
                price: h,
                lineColor: '#FF0000',
                textColor: '#FF0000',
                lineStyle: 2,
                lineLength: 50,
                lineWidth: 2,
                bodyTextColor: '#FFFFFF',
                bodyBorderColor: '#000000',
                bodyBackgroundColor: '#FF0000',
                extendLeft: false
            });
        });
        
        recentLows.slice(-VR).forEach((l, i) => {
            chartTargets.push({
                text: `Low #${i + 1} (${l.toFixed(4)})`,
                price: l,
                lineColor: '#00FF00',
                textColor: '#00FF00',
                lineStyle: 2,
                lineLength: 50,
                lineWidth: 2,
                bodyTextColor: '#FFFFFF',
                bodyBorderColor: '#000000',
                bodyBackgroundColor: '#00FF00',
                extendLeft: false
            });
        });

        // PRESERVE EXISTING TP/SL MARKS - only add high/low marks
        const existingMarks = gb.data.pairLedger.customChartTargets || [];
        
        // Filter out old high/low marks to avoid duplicates
        const filteredExisting = existingMarks.filter(mark => 
            !mark.text?.includes('High #') && 
            !mark.text?.includes('Low #') &&
            !mark.text?.includes('Entry') &&
            !mark.text?.includes('TP') &&
            !mark.text?.includes('SL')
        );

        // Combine existing TP/SL marks with new high/low marks
        gb.data.pairLedger.customChartTargets = [...filteredExisting, ...chartTargets];

    } catch (err) {
        console.log("❌ Error in trackHighsLowsArray:", err.message);
    }
}


// ==================== UPDATED ENHANCED TICK FUNCTION ====================

function enhancedTickMicroSwingVerbose() {
try {
// If a tracked open position exists, ensure marks show and monitoring runs
// top of enhancedTickMicroSwingVerbose — replace previous position-check blocks with this
const haveTrackedPos = hasOpenFuturesPosition();
if (haveTrackedPos) {
// Show marks and monitor the tracked position (don't force reset here)
updateTradeMarks();
monitorTrade(gb.data.price || (gb.data.candlesClose && gb.data.candlesClose.slice(-1)[0]));
startPositionWatcher();
} else {
// No tracked position — clear marks once (do not force a reset every tick)
clearChartMarks();
}


    // ------------------------------
    // FETCH CURRENT PRICE FIRST
    // ------------------------------
    let price = 0;
    if (gb.data.candlesClose && gb.data.candlesClose.length > 0) {
        price = gb.data.candlesClose[gb.data.candlesClose.length - 1];
    } else if (gb.data.bid && gb.data.ask) {
        price = (gb.data.bid + gb.data.ask) / 2;
    } else if (gb.data.price) {
        price = gb.data.price;
    } else {
        console.log("⚠️ Price missing, skipping tick");
        return;
    }
    gb.data.price = price;

    // ------------------------------
    // MICRO SWING HIGH / LOW CALCULATION
    // ------------------------------
    const lookback = MICRO_SWING_LOOKBACK;
    const highs = (gb.data.candlesHigh || []).slice(-lookback - 1);
    const lows  = (gb.data.candlesLow  || []).slice(-lookback - 1);
    const volumes = (gb.data.candlesVolume || []).slice(-lookback - 1);

    if (highs.length < lookback + 1 || lows.length < lookback + 1) {
        console.log("⚠️ Not enough candle data yet for micro-swing");
        return;
    }

    const prev2High = highs[0];
    const prevHigh  = highs[1];
    const currHigh  = highs[2];

    const prev2Low  = lows[0];
    const prevLow   = lows[1];
    const currLow   = lows[2];

    // ------------------------------
    // SLOPE / VOLUME TREND / EMA BONUS
    // ------------------------------
    const slope = calculateSlope(gb.data.candlesClose, lookback);

    let volumeScore = volumes[volumes.length - 1] || 0;
    let volumeTrend = "flat";
    if (volumes.length >= 3) {
        const lastVolumes = volumes.slice(-3);
        volumeTrend = lastVolumes[2] > lastVolumes[1] && lastVolumes[1] > lastVolumes[0]
            ? "up"
            : lastVolumes[2] < lastVolumes[1] && lastVolumes[1] < lastVolumes[0]
            ? "down"
            : "flat";
    }

    const volScore = getVolumeScore(volumeScore);

    let emaBonus = 0;
    if (gb.data.ema1 && gb.data.ema2) {
        emaBonus = gb.data.ema1 > gb.data.ema2 ? 1 : gb.data.ema1 < gb.data.ema2 ? -1 : 0;
    }

    // ------------------------------
    // GAP CALCULATIONS
    // ------------------------------
    const minGap = 0.1;
    const gapLongSimple = currHigh - prevLow;
    const gapShortSimple = prevHigh - currLow;
    const gapValidLong  = gapLongSimple >= minGap;
    const gapValidShort = gapShortSimple >= minGap;

    // ------------------------------
    // MOMENTUM
    // ------------------------------
    const recentCloses = gb.data.candlesClose.slice(-MICRO_SWING_LOOKBACK - 1);
    let momentumData = { current: 0, slope: 0 };
    if (recentCloses.length >= 2) momentumData = calculateMomentum(recentCloses);
    const momentumPercent = (momentumData.current * 100);

    let totalScore = 0;
    if (gapValidLong) totalScore++;
    if (gapValidShort) totalScore++;
    totalScore += volScore;
    totalScore += emaBonus;

    // ------------------------------
    // LOGGING SWING ANALYSIS
    // ------------------------------
    console.log("==================================================");
    console.log(
        "Price: " + price.toFixed(4) +
        " | Spread: " + ((gb.data.ask && gb.data.bid) ? (gb.data.ask - gb.data.bid).toFixed(2) : "N/A")
    );

    // Only show position status if we have one
    if (currentPosition && currentPosition.isOpen) {
        const pnl = currentPosition.type === 'long' ? 
            (price - currentPosition.entry) : 
            (currentPosition.entry - price);
        const pnlPercent = (pnl / currentPosition.entry * 100).toFixed(2);
        console.log(`📊 ACTIVE ${currentPosition.type.toUpperCase()} POSITION`);
        console.log(`   Entry: $${currentPosition.entry.toFixed(4)} | Current: $${price.toFixed(4)}`);
        console.log(`   P&L: $${pnl.toFixed(4)} (${pnlPercent}%)`);
        console.log(`   TP: $${currentPosition.tp.toFixed(4)} | SL: $${currentPosition.sl.toFixed(4)}`);
    } else {
        // Only show highs/lows analysis when no position
        console.log(
            "Highs: prev2High=" + prev2High + " | prevHigh=" + prevHigh + " | currHigh=" + currHigh
        );
        console.log(
            "Lows: prev2Low=" + prev2Low + " | prevLow=" + prevLow + " | currLow=" + currLow
        );
        console.log(
            "Gap checks (2HL): LongGap=" + gapLongSimple.toFixed(4) + " | ShortGap=" + gapShortSimple.toFixed(4) + " | Minimum Gap: " + minGap
        );
    }

    console.log("Slope: " + slope.toFixed(6) + ", Momentum: " + momentumPercent.toFixed(3) + "%" + ", Volume Score: " + volScore + ", Volume Trend: " + volumeTrend);
    console.log("EMA bonus: " + emaBonus);
    console.log("Total Swing Score (diagnostic): " + totalScore + "/4");

    // ------------------------------
    // MARK HIGHS / LOWS ON CHART (ONLY IF NO POSITION)
    // ------------------------------
    if (!currentPosition || !currentPosition.isOpen) {
        trackHighsLowsArray(highs, lows);
    }

    // ------------------------------
    // MANAGE EXISTING POSITION
    // ------------------------------
    manageFuturesPositionSimple(price);

    // ------------------------------
    // EVALUATE & EXECUTE TRADES (ONLY IF NO POSITION)
    // ------------------------------
    if (!currentPosition || !currentPosition.isOpen) {
        evaluateAndExecuteTrade({
            prev2High,
            prevHigh, 
            currHigh,
            prev2Low,
            prevLow,
            currLow,
            close: gb.data.candlesClose,
            volumeArray: volumes
        });
    } else {
        console.log("⏹️ Position active - skipping new trade evaluation");
    }

    console.log("==================================================");

} catch (err) {
    console.log(`❌ Error in enhanced tick: ${err.message}`);
}

}

// --- RUN TICK ---
enhancedTickMicroSwingVerbose();
