const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// --- GAME STATE MACHINE ---
let gameState = 'menu'; 
let score = 0;
let combo = 0;
let maxCombo = 0;
let hits = { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
let activeTargets = [];
let floatingTexts = [];

// --- AUDIO & BEATMAP STATE ---
let audioCtx;
let audioBuffer;
let audioSource;
let musicGainNode; 
let gameStartTime = 0;
let parsedBeatmap = [];
let endTimeMs = 0;

// --- SONG PLAYLIST ---
const playlist = [
    {
        title: "Don't Play! (Very Difficult)",
        audioPath: "song.ogg", 
        mapPath: "map.osu",    
        arTime: 600,           
        color: "#ec4899"       
    },
    {
        title: "Appetizer Track (Easy)",
        audioPath: "easy_song.mp3", 
        mapPath: "easy_map.osu",    
        arTime: 1200,               
        color: "#06b6d4"            
    }
];
let currentSong = null;

// --- CONTROLS & HOLD STATE ---
let currentMouseX = 0;
let currentMouseY = 0;
let tapKey1 = 'z';
let tapKey2 = 'x';
let keysHeld = { key1: false, key2: false, mouse: false };

// --- UI SETUP (RESTORED NEON THEME!) ---
const configDiv = document.createElement('div');
configDiv.className = "mt-6 flex flex-col items-center space-y-4 w-full";
configDiv.innerHTML = `
    <div class="space-x-4">
        <label class="text-pink-500 font-bold text-lg">Key 1: <input type="text" id="key1Input" value="z" maxlength="1" class="text-black text-center w-12 ml-1 rounded p-1"></label>
        <label class="text-cyan-400 font-bold text-lg ml-4">Key 2: <input type="text" id="key2Input" value="x" maxlength="1" class="text-black text-center w-12 ml-1 rounded p-1"></label>
    </div>
    <div class="flex items-center space-x-3 w-64">
        <span class="text-gray-300 font-bold">Music Volume:</span>
        <input type="range" id="volumeSlider" min="0" max="1" step="0.05" value="0.5" class="w-full accent-pink-500">
    </div>
    <p class="text-gray-400 text-sm mt-2">Hover mouse. Press configured keys to tap. Hold for sliders.</p>
`;
canvas.parentNode.insertBefore(configDiv, canvas.nextSibling);

document.getElementById('key1Input').addEventListener('input', (e) => tapKey1 = e.target.value.toLowerCase());
document.getElementById('key2Input').addEventListener('input', (e) => tapKey2 = e.target.value.toLowerCase());
document.getElementById('volumeSlider').addEventListener('input', (e) => {
    if (musicGainNode) musicGainNode.gain.value = e.target.value;
});

// --- SFX SYNTHESIZER ---
function playSFX(type) {
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain); gain.connect(audioCtx.destination); 
    let now = audioCtx.currentTime;
    
    if (type === 'perfect') {
        osc.type = 'triangle'; osc.frequency.setValueAtTime(1200, now); osc.frequency.exponentialRampToValueAtTime(2000, now + 0.1);
        gain.gain.setValueAtTime(0.3, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);
        osc.start(now); osc.stop(now + 0.1);
    } else if (type === 'hit') {
        osc.type = 'square'; osc.frequency.setValueAtTime(400, now);
        gain.gain.setValueAtTime(0.2, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.05);
        osc.start(now); osc.stop(now + 0.05);
    } else if (type === 'sliderTick') {
        osc.type = 'sine'; osc.frequency.setValueAtTime(800, now);
        gain.gain.setValueAtTime(0.1, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.05);
        osc.start(now); osc.stop(now + 0.05);
    } else if (type === 'miss') {
        osc.type = 'sine'; osc.frequency.setValueAtTime(150, now); osc.frequency.exponentialRampToValueAtTime(40, now + 0.2);
        gain.gain.setValueAtTime(0.4, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);
        osc.start(now); osc.stop(now + 0.2);
    }
}

// --- CORE ASSET LOADER ---
async function loadAndStartSong(songIndex) {
    gameState = 'loading';
    currentSong = playlist[songIndex];
    
    score = 0; combo = 0; maxCombo = 0;
    hits = { perfect: 0, great: 0, good: 0, bad: 0, miss: 0 };
    activeTargets = []; floatingTexts = [];

    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ec4899"; ctx.font = "bold 24px Arial"; ctx.textAlign = "center";
    ctx.fillText(`Heating up the grill for: ${currentSong.title}...`, canvas.width / 2, canvas.height / 2);
    await new Promise(resolve => setTimeout(resolve, 50));

    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (!musicGainNode) {
            musicGainNode = audioCtx.createGain();
            musicGainNode.connect(audioCtx.destination);
        }
        musicGainNode.gain.value = document.getElementById('volumeSlider').value;

        const audioRes = await fetch(currentSong.audioPath); 
        if (!audioRes.ok) throw new Error(`Could not find ${currentSong.audioPath}`);
        const arrayBuffer = await audioRes.arrayBuffer();
        audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

        const osuRes = await fetch(currentSong.mapPath);
        if (!osuRes.ok) throw new Error(`Could not find ${currentSong.mapPath}`);
        const osuText = await osuRes.text();
        parseOsuBeatmap(osuText);

        startGame();
    } catch (error) {
        ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#ef4444"; ctx.fillText("Error: " + error.message, canvas.width / 2, canvas.height / 2);
        setTimeout(() => gameState = 'menu', 3000); 
    }
}

// --- OSU PARSER ---
function parseOsuBeatmap(text) {
    parsedBeatmap = [];
    const lines = text.split('\n');
    
    let inHitObjects = false;
    let inTimingPoints = false;
    
    let lastX = -1; let lastY = -1; let stackCount = 0;
    endTimeMs = 0;

    let currentSliderMultiplier = 1.0;
    let currentBeatLength = 500; 

    for (let line of lines) {
        line = line.trim();
        
        if (line.startsWith('SliderMultiplier:')) {
            currentSliderMultiplier = parseFloat(line.split(':')[1]);
            continue;
        }

        if (line === '[TimingPoints]') { inTimingPoints = true; inHitObjects = false; continue; }
        if (line === '[HitObjects]') { inHitObjects = true; inTimingPoints = false; continue; }

        if (inTimingPoints && line !== '') {
            let parts = line.split(',');
            if (parts.length >= 2) {
                let val = parseFloat(parts[1]);
                if (val > 0 && currentBeatLength === 500) currentBeatLength = val; 
            }
        }

        if (!inHitObjects || line === '') continue;

        let parts = line.split(',');
        if (parts.length >= 3) {
            let osuX = parseInt(parts[0]); let osuY = parseInt(parts[1]); let timeMs = parseInt(parts[2]);
            let typeFlags = parseInt(parts[3]); let isSlider = (typeFlags & 2) !== 0;

            if (Math.abs(osuX - lastX) < 3 && Math.abs(osuY - lastY) < 3) stackCount++;
            else stackCount = 0;
            lastX = osuX; lastY = osuY;

            let canvasX = Math.max(70, Math.min(canvas.width - 70, ((osuX + (stackCount * 5)) / 512) * canvas.width));
            let canvasY = Math.max(70, Math.min(canvas.height - 70, ((osuY + (stackCount * 5)) / 384) * canvas.height));
            
            let endCanvasX = canvasX; let endCanvasY = canvasY; 
            let endTime = timeMs;
            let slides = 1;

            if (isSlider && parts.length > 7) {
                let curveData = parts[5].split('|');
                if (curveData.length > 1) {
                    let lastPoint = curveData[curveData.length - 1].split(':');
                    if (lastPoint.length === 2) {
                        endCanvasX = Math.max(70, Math.min(canvas.width - 70, (parseInt(lastPoint[0]) / 512) * canvas.width));
                        endCanvasY = Math.max(70, Math.min(canvas.height - 70, (parseInt(lastPoint[1]) / 384) * canvas.height));
                    }
                }
                
                slides = parseInt(parts[6]) || 1; 
                let pixelLength = parseFloat(parts[7]);
                
                let singlePassDuration = (pixelLength / (100 * currentSliderMultiplier)) * currentBeatLength;
                endTime = timeMs + (singlePassDuration * slides); 
            }

            if (endTime > endTimeMs) endTimeMs = endTime;

            parsedBeatmap.push({
                type: isSlider ? 'slider' : 'circle',
                x: canvasX, y: canvasY, endX: endCanvasX, endY: endCanvasY,
                hitTime: timeMs, endTime: endTime, 
                slides: slides, 
                spawned: false
            });
        }
    }
}

// --- BOOTSTRAP GAME ---
function startGame() {
    audioSource = audioCtx.createBufferSource(); 
    audioSource.buffer = audioBuffer; 
    audioSource.connect(musicGainNode); 
    
    let leadInTime = 1.5;
    gameStartTime = audioCtx.currentTime + leadInTime; 
    audioSource.start(gameStartTime); 
    
    gameState = 'playing';
}

function stopGameAndShowResults() {
    if (audioSource) { audioSource.stop(); audioSource.disconnect(); }
    gameState = 'results';
}

// --- HIT DETECTION ---
function attemptHit() {
    let currentTimeMs = (audioCtx.currentTime - gameStartTime) * 1000;
    let hitRegistered = false;
    let hitableTargets = activeTargets.filter(t => !t.isActiveSlider).sort((a, b) => a.hitTime - b.hitTime);

    for (let i = 0; i < hitableTargets.length; i++) {
        let t = hitableTargets[i];
        let dist = Math.hypot(currentMouseX - t.x, currentMouseY - t.y);

        if (dist < t.baseRadius + 40) { 
            let msDifference = Math.abs(t.hitTime - currentTimeMs);
            let hitWindow = t.type === 'slider' ? 300 : 200; 

            if (msDifference < hitWindow) { 
                
                if (t.type === 'slider') {
                    playSFX('perfect'); 
                    t.isActiveSlider = true;
                    floatingTexts.push({ x: t.x, y: t.y, text: "Hold!", alpha: 1.0, color: "#10b981" });
                    hitRegistered = true; break;
                } else {
                    playSFX(msDifference < 50 ? 'perfect' : 'hit');
                    if (msDifference < 50) { score += 350 * (combo + 1); combo++; hits.perfect++; floatingTexts.push({ x: t.x, y: t.y, text: "350", alpha: 1.0, color: "#ec4899" }); }
                    else if (msDifference < 100) { score += 300 * (combo + 1); combo++; hits.great++; floatingTexts.push({ x: t.x, y: t.y, text: "300", alpha: 1.0, color: "#06b6d4" }); }
                    else if (msDifference < 150) { score += 150 * (combo + 1); combo++; hits.good++; floatingTexts.push({ x: t.x, y: t.y, text: "150", alpha: 1.0, color: "#10b981" }); }
                    else { score += 50; combo = 0; hits.bad++; floatingTexts.push({ x: t.x, y: t.y, text: "50", alpha: 1.0, color: "#ef4444" }); }
                    
                    if (combo > maxCombo) maxCombo = combo;
                    activeTargets.splice(activeTargets.indexOf(t), 1); hitRegistered = true; break; 
                }
            } else {
                combo = 0; hits.miss++; playSFX('miss');
                floatingTexts.push({ x: t.x, y: t.y, text: "Miss", alpha: 1.0, color: "#6b7280" });
                activeTargets.splice(activeTargets.indexOf(t), 1); hitRegistered = true; break; 
            }
        }
    }
    if (!hitRegistered) { combo = 0; playSFX('miss'); }
}

// --- MAIN LOOP (STATE MACHINE) ---
function renderLoop() {
    ctx.fillStyle = '#000000'; 
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (gameState === 'menu') {
        renderMenu();
    } else if (gameState === 'playing') {
        renderPlaying();
    } else if (gameState === 'results') {
        renderResults();
    }

    requestAnimationFrame(renderLoop);
}

// 1. RENDER MENU
function renderMenu() {
    ctx.textAlign = "center";
    ctx.fillStyle = "#06b6d4"; 
    ctx.font = "bold 50px Arial";
    ctx.fillText("SELECT YOUR TRACK", canvas.width / 2, 100);

    let boxWidth = 400; let boxHeight = 150;
    let startX = (canvas.width / 2) - boxWidth / 2;

    for (let i = 0; i < playlist.length; i++) {
        let song = playlist[i];
        let boxY = 200 + (i * 180);

        let isHovering = currentMouseX >= startX && currentMouseX <= startX + boxWidth && 
                         currentMouseY >= boxY && currentMouseY <= boxY + boxHeight;

        ctx.fillStyle = isHovering ? "#1f2937" : "#111827"; 
        ctx.fillRect(startX, boxY, boxWidth, boxHeight);
        ctx.strokeStyle = isHovering ? "#ffffff" : song.color;
        ctx.lineWidth = 4;
        ctx.strokeRect(startX, boxY, boxWidth, boxHeight);

        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 28px Arial";
        ctx.fillText(song.title, canvas.width / 2, boxY + 70);
        
        ctx.fillStyle = "#9ca3af";
        ctx.font = "18px Arial";
        ctx.fillText(`Approach Time: ${song.arTime}ms`, canvas.width / 2, boxY + 110);
    }
}

// 2. RENDER PLAYING 
function renderPlaying() {
    let currentTimeMs = (audioCtx.currentTime - gameStartTime) * 1000;
    let isCurrentlyHolding = keysHeld.key1 || keysHeld.key2 || keysHeld.mouse;

    if (currentTimeMs > endTimeMs + 2000) {
        stopGameAndShowResults();
        return;
    }

    for (let note of parsedBeatmap) {
        if (!note.spawned && currentTimeMs >= note.hitTime - currentSong.arTime) {
            note.spawned = true;
            activeTargets.push({
                ...note, 
                baseRadius: 70, 
                approachRadius: 220, 
                color: currentSong.color, // Using the song's accent color
                isActiveSlider: false
            });
        }
    }

    ctx.textAlign = "left"; ctx.fillStyle = "#ec4899"; ctx.font = "bold 24px Arial";
    ctx.fillText(`Score: ${score}`, 20, 40);
    ctx.fillStyle = "#06b6d4"; ctx.fillText(`Combo: x${combo}`, 20, 70);

    for (let i = activeTargets.length - 1; i >= 0; i--) {
        let t = activeTargets[i];
        let timeRemaining = t.hitTime - currentTimeMs;
        let progress = 1 - (timeRemaining / currentSong.arTime);
        let currentAlpha = Math.min(1, Math.max(0, progress * 4)); 

        if (t.isActiveSlider) {
            let timeHeld = currentTimeMs - t.hitTime;
            let totalDuration = t.endTime - t.hitTime;
            let sliderProgress = timeHeld / totalDuration;
            
            if (sliderProgress >= 0.95) {
                score += 350 * (combo + 1); combo++; hits.perfect++; if(combo > maxCombo) maxCombo = combo;
                floatingTexts.push({ x: t.endX, y: t.endY, text: "350", alpha: 1.0, color: "#ec4899" });
                playSFX('perfect'); activeTargets.splice(i, 1); continue;
            }

            let singlePassDuration = totalDuration / t.slides;
            let currentPass = Math.floor(timeHeld / singlePassDuration);
            let passProgress = (timeHeld % singlePassDuration) / singlePassDuration;

            if (currentPass >= t.slides) {
                passProgress = 1; currentPass = t.slides - 1;
            }

            let ballProgress = (currentPass % 2 !== 0) ? (1 - passProgress) : passProgress;
            let ballX = t.x + (t.endX - t.x) * ballProgress; 
            let ballY = t.y + (t.endY - t.y) * ballProgress;
            let dist = Math.hypot(currentMouseX - ballX, currentMouseY - ballY);
            let followRadius = t.baseRadius * 4.5;

            if (!isCurrentlyHolding || dist > followRadius) {
                if (sliderProgress >= 0.75) {
                    score += 150 * (combo + 1); combo++; hits.good++; if(combo > maxCombo) maxCombo = combo;
                    floatingTexts.push({ x: ballX, y: ballY, text: "150", alpha: 1.0, color: "#10b981" });
                    playSFX('hit'); activeTargets.splice(i, 1); continue;
                } else {
                    combo = 0; hits.miss++; floatingTexts.push({ x: ballX, y: ballY, text: "Miss", alpha: 1.0, color: "#6b7280" });
                    playSFX('miss'); activeTargets.splice(i, 1); continue;
                }
            }

            ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.endX, t.endY);
            ctx.strokeStyle = "rgba(16, 185, 129, 0.3)"; ctx.lineWidth = t.baseRadius * 2; ctx.lineCap = "round"; ctx.stroke();
            
            if (t.slides > 1) {
                ctx.beginPath(); ctx.arc(t.endX, t.endY, t.baseRadius + 10, 0, Math.PI * 2);
                ctx.strokeStyle = "rgba(255, 255, 255, 0.5)"; ctx.lineWidth = 4; ctx.stroke();
            }

            ctx.beginPath(); ctx.arc(ballX, ballY, t.baseRadius, 0, Math.PI * 2); ctx.fillStyle = "#ec4899"; ctx.fill();
            ctx.beginPath(); ctx.arc(ballX, ballY, followRadius, 0, Math.PI * 2); ctx.strokeStyle = "rgba(236, 72, 153, 0.6)"; ctx.lineWidth = 2; ctx.stroke();
            
            if (Math.random() > 0.8) playSFX('sliderTick');
            continue; 
        }

        if (timeRemaining < -150) {
            combo = 0; hits.miss++; floatingTexts.push({ x: t.x, y: t.y, text: "Miss", alpha: 1.0, color: "#6b7280" });
            playSFX('miss'); activeTargets.splice(i, 1); continue; 
        }

        ctx.globalAlpha = currentAlpha; 
        if (t.type === 'slider') {
            ctx.beginPath(); ctx.moveTo(t.x, t.y); ctx.lineTo(t.endX, t.endY);
            ctx.strokeStyle = "rgba(16, 185, 129, 0.3)"; ctx.lineWidth = t.baseRadius * 2; ctx.lineCap = "round"; ctx.stroke();
            
            if (t.slides > 1) {
                ctx.beginPath(); ctx.arc(t.endX, t.endY, t.baseRadius + 10, 0, Math.PI * 2);
                ctx.strokeStyle = "rgba(255, 255, 255, 0.5)"; ctx.lineWidth = 4; ctx.stroke();
            }
        }

        ctx.beginPath(); ctx.arc(t.x, t.y, t.baseRadius, 0, Math.PI * 2); ctx.fillStyle = t.color; ctx.fill();
        let currentRadius = t.approachRadius - ((t.approachRadius - t.baseRadius) * progress);
        ctx.beginPath(); ctx.arc(t.x, t.y, Math.max(currentRadius, t.baseRadius), 0, Math.PI * 2);
        ctx.strokeStyle = currentSong.color; ctx.lineWidth = 4; ctx.stroke();
        ctx.globalAlpha = 1.0; 
    }

    for (let i = floatingTexts.length - 1; i >= 0; i--) {
        let ft = floatingTexts[i]; ft.y -= 1.5; ft.alpha -= 0.02;
        ctx.globalAlpha = Math.max(ft.alpha, 0); ctx.fillStyle = ft.color; ctx.font = "bold 22px Arial"; ctx.textAlign = "center";
        ctx.fillText(ft.text, ft.x, ft.y); ctx.globalAlpha = 1.0; 
        if (ft.alpha <= 0) floatingTexts.splice(i, 1);
    }
}

// 3. RENDER RESULTS
function renderResults() {
    let totalHits = hits.perfect + hits.great + hits.good + hits.bad + hits.miss;
    let accuracy = totalHits === 0 ? 0 : ((hits.perfect + (hits.great * 0.8) + (hits.good * 0.4) + (hits.bad * 0.1)) / totalHits) * 100;

    let grade = "D"; let gradeColor = "#6b7280";
    if (accuracy >= 95) { grade = "S"; gradeColor = "#fbbf24"; } 
    else if (accuracy >= 90) { grade = "A"; gradeColor = "#10b981"; } 
    else if (accuracy >= 80) { grade = "B"; gradeColor = "#3b82f6"; } 
    else if (accuracy >= 70) { grade = "C"; gradeColor = "#8b5cf6"; } 

    ctx.textAlign = "center";
    ctx.fillStyle = "#ec4899"; ctx.font = "bold 60px Arial"; ctx.fillText("SERVICE COMPLETE", canvas.width / 2, 80);
    
    ctx.fillStyle = gradeColor; ctx.font = "bold 150px Arial"; ctx.fillText(grade, canvas.width - 200, 250);
    
    ctx.fillStyle = "#ffffff"; ctx.font = "bold 30px Arial"; ctx.textAlign = "left";
    let startX = 200;
    ctx.fillText(`Final Score: ${score}`, startX, 150);
    ctx.fillText(`Max Combo: x${maxCombo}`, startX, 200);
    ctx.fillText(`Accuracy: ${accuracy.toFixed(2)}%`, startX, 250);
    
    ctx.font = "24px Arial";
    ctx.fillStyle = "#ec4899"; ctx.fillText(`Perfect (350): ${hits.perfect}`, startX, 320);
    ctx.fillStyle = "#06b6d4"; ctx.fillText(`Great (300): ${hits.great}`, startX, 360);
    ctx.fillStyle = "#10b981"; ctx.fillText(`Good (150): ${hits.good}`, startX, 400);
    ctx.fillStyle = "#ef4444"; ctx.fillText(`Bad (50): ${hits.bad}`, startX, 440);
    ctx.fillStyle = "#6b7280"; ctx.fillText(`Misses: ${hits.miss}`, startX, 480);

    let btnW = 300; let btnH = 60;
    let btnX = (canvas.width / 2) - (btnW / 2); let btnY = 500;
    let isHovering = currentMouseX >= btnX && currentMouseX <= btnX + btnW && currentMouseY >= btnY && currentMouseY <= btnY + btnH;
    
    ctx.fillStyle = isHovering ? "#ec4899" : "#111827";
    ctx.fillRect(btnX, btnY, btnW, btnH);
    ctx.strokeStyle = "#ec4899"; ctx.lineWidth = 3; ctx.strokeRect(btnX, btnY, btnW, btnH);
    ctx.fillStyle = isHovering ? "#000000" : "#ec4899"; ctx.textAlign = "center";
    ctx.fillText("Back to Menu", canvas.width / 2, btnY + 38);
}

// --- EVENT LISTENERS ---
canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    currentMouseX = e.clientX - rect.left; currentMouseY = e.clientY - rect.top;
});

canvas.addEventListener('mousedown', (e) => {
    if (gameState === 'menu') {
        let boxWidth = 400; let boxHeight = 150;
        let startX = (canvas.width / 2) - boxWidth / 2;
        for (let i = 0; i < playlist.length; i++) {
            let boxY = 200 + (i * 180);
            if (currentMouseX >= startX && currentMouseX <= startX + boxWidth && 
                currentMouseY >= boxY && currentMouseY <= boxY + boxHeight) {
                loadAndStartSong(i);
            }
        }
    } else if (gameState === 'playing') {
        keysHeld.mouse = true; attemptHit();
    } else if (gameState === 'results') {
        let btnW = 300; let btnH = 60;
        let btnX = (canvas.width / 2) - (btnW / 2); let btnY = 500;
        if (currentMouseX >= btnX && currentMouseX <= btnX + btnW && currentMouseY >= btnY && currentMouseY <= btnY + btnH) {
            gameState = 'menu'; 
        }
    }
});

window.addEventListener('mouseup', () => { keysHeld.mouse = false; }); 
window.addEventListener('keydown', (e) => {
    if (e.repeat || gameState !== 'playing') return; 
    const key = e.key.toLowerCase();
    if (key === tapKey1) { keysHeld.key1 = true; attemptHit(); }
    if (key === tapKey2) { keysHeld.key2 = true; attemptHit(); }
});
window.addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    if (key === tapKey1) keysHeld.key1 = false; 
    if (key === tapKey2) keysHeld.key2 = false; 
});

requestAnimationFrame(renderLoop);