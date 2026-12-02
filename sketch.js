var handPose = globalThis.handPose ?? null;
var video = globalThis.video ?? null;
var mirrorBuffer = globalThis.mirrorBuffer ?? null;
var handLocal = globalThis.handLocal ?? [];
var hueValue = globalThis.hueValue ?? 0;

// Fade ON by default so trails clear out and keep the canvas uncluttered (Spacebar toggles)
var spacebarIsPressed = globalThis.spacebarIsPressed ?? true;
var mIsPressed = globalThis.mIsPressed ?? false;

// Live DJ cue states
var lingerMode = globalThis.lingerMode ?? false; // 'L' toggles longer trails; press again for normal
var burstEnergy = globalThis.burstEnergy ?? 0;  // 'B' triggers an outward visual burst

// Web Audio API mic analyzer for beat & pitch
var micCtx = globalThis.micCtx ?? null;
var micStream = globalThis.micStream ?? null;
var micAnalyser = globalThis.micAnalyser ?? null;
var timeData = globalThis.timeData ?? null;
var freqData = globalThis.freqData ?? null;

// Beat & pitch tracking state
var energyHistory = globalThis.energyHistory ?? 0;
var beatPulse = globalThis.beatPulse ?? 0;
var lastBeatMs = globalThis.lastBeatMs ?? 0;
var smoothedPitch = globalThis.smoothedPitch ?? 0.5;

var statusText = 'Starting camera & hand tracking...';
var isSettingUp = false;

// Adjust Settings:
var bminSense = -0.03;
var bmaxSense = 0;
var bminSize = 12;
var bmaxSize = 54;

var FADE_ALPHA = 11;        // Normal trail fade (5 = slower, 11 = balanced, 20+ = faster)
var LINGER_FADE_ALPHA = 2.5;// Low alpha when 'L' linger mode is active so trails hang longer
var BEAT_RATIO = 1.25;
var BEAT_COOLDOWN_MS = 135;
var BEAT_SIZE_BOOST = 22;

function getSoundButtonRect() {
  return { x: 46, y: 14, w: 164, h: 32 };
}

function isPointInRect(px, py, r) {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

async function setup() {
  createCanvas(windowWidth, windowHeight);
  background(0);
  mirrorBuffer = createGraphics(windowWidth, windowHeight);

  if (isSettingUp) return;
  isSettingUp = true;

  try {
    if (!video) {
      statusText = 'Requesting webcam...';
      video = createCapture(VIDEO);
      video.size(windowWidth, windowHeight);
      video.hide();
    }

    if (!handPose) {
      statusText = 'Loading handPose model...';
      handPose = await ml5.handPose();
    }

    handPose.detectStart(video, handTrack);
    statusText = 'Ready — click Sound button or press M';

    // Non-blocking mic attempt after setup finishes so it never freezes startup
    if (!mIsPressed) {
      toggleMic();
    }
  } catch (err) {
    statusText = 'Setup error (check console / camera permission)';
    print('Setup error:', err);
  } finally {
    isSettingUp = false;
  }
}

async function toggleMic() {
  if (!mIsPressed) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!micCtx) {
        micCtx = new AudioCtx();
      }
      if (micCtx.state === 'suspended') {
        await micCtx.resume();
      }

      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });
      const source = micCtx.createMediaStreamSource(micStream);

      micAnalyser = micCtx.createAnalyser();
      micAnalyser.fftSize = 1024;
      micAnalyser.smoothingTimeConstant = 0.45;

      timeData = new Uint8Array(micAnalyser.fftSize);
      freqData = new Uint8Array(micAnalyser.frequencyBinCount);

      source.connect(micAnalyser);

      mIsPressed = true;
      statusText = 'Sound ON';
      print('Mic ON! (Listening for beat & pitch)');
    } catch (err) {
      statusText = 'Click "Enable Sound" to allow mic';
      print('Mic waiting for interaction / error:', err);
    }
  } else {
    if (micStream) {
      micStream.getTracks().forEach((track) => track.stop());
      micStream = null;
    }
    if (micCtx) {
      await micCtx.close();
      micCtx = null;
    }
    micAnalyser = null;
    timeData = null;
    freqData = null;
    beatPulse = 0;
    smoothedPitch = 0.5;
    mIsPressed = false;
    statusText = 'Sound OFF';
    print('Mic OFF!');
  }
}

function analyzeBeatAndPitch() {
  if (!mIsPressed || !micAnalyser || !timeData || !freqData) {
    beatPulse = max(0, beatPulse - 0.09);
    return { beat: beatPulse, pitch: smoothedPitch };
  }

  micAnalyser.getByteTimeDomainData(timeData);
  micAnalyser.getByteFrequencyData(freqData);

  let sumSq = 0;
  for (let i = 0; i < timeData.length; i++) {
    const norm = (timeData[i] - 128) / 128;
    sumSq += norm * norm;
  }
  const instantEnergy = Math.sqrt(sumSq / timeData.length);

  energyHistory = lerp(energyHistory, instantEnergy, 0.08);
  const now = millis();

  if (
    instantEnergy > 0.0035 &&
    instantEnergy > energyHistory * BEAT_RATIO &&
    now - lastBeatMs > BEAT_COOLDOWN_MS
  ) {
    beatPulse = 1.0;
    lastBeatMs = now;
  } else {
    beatPulse = max(0, beatPulse - 0.09);
  }

  let weightedSum = 0;
  let magSum = 0;
  const maxBin = Math.min(freqData.length - 1, Math.floor(freqData.length * 0.65));

  for (let bin = 1; bin <= maxBin; bin++) {
    const mag = freqData[bin];
    if (mag > 18) {
      weightedSum += bin * mag;
      magSum += mag;
    }
  }

  if (magSum > 0) {
    const centroidBin = weightedSum / magSum;
    const rawPitch = constrain(map(centroidBin, 6, 95, 0, 1), 0, 1);
    smoothedPitch = lerp(smoothedPitch, rawPitch, 0.25);
  }

  return { beat: beatPulse, pitch: smoothedPitch };
}

function pitchToBaseHue(p) {
  if (p < 0.5) {
    return lerp(372, 295, p * 2) % 360;
  }
  return lerp(295, 195, (p - 0.5) * 2) % 360;
}

function drawSoundButton() {
  const btn = getSoundButtonRect();
  const hovered = isPointInRect(mouseX, mouseY, btn);

  colorMode(RGB);
  push();
  if (mIsPressed) {
    fill(hovered ? color(40, 185, 130, 235) : color(25, 150, 105, 215));
    stroke(120, 255, 200, 220);
  } else {
    fill(hovered ? color(75, 75, 90, 235) : color(45, 45, 55, 210));
    stroke(180, 180, 195, 170);
  }
  strokeWeight(1.5);
  rect(btn.x, btn.y, btn.w, btn.h, 16);

  noStroke();
  fill(mIsPressed ? color(130, 255, 195) : color(255, 110, 110));
  circle(btn.x + 16, btn.y + btn.h / 2, 9);

  fill(255);
  textAlign(LEFT, CENTER);
  textSize(12);
  text(mIsPressed ? 'Sound Detect: ON' : 'Enable Sound (M)', btn.x + 28, btn.y + btn.h / 2 + 0.5);

  if (lingerMode) {
    fill(255, 185, 80, 225);
    noStroke();
    rect(btn.x + btn.w + 10, btn.y + 4, 96, 24, 12);
    fill(20);
    textSize(11);
    text('LINGER ON (L)', btn.x + btn.w + 20, btn.y + 16.5);
  }

  // Helpful small status note while initializing or if mic needs a click
  if (!mIsPressed && statusText) {
    fill(210, 210, 220, 190);
    textSize(11);
    text(statusText, btn.x, btn.y + btn.h + 14);
  }
  pop();
}

function draw() {
  if (!mirrorBuffer) return;

  if (video && video.width > 0 && video.height > 0) {
    mirrorBuffer.push();
    mirrorBuffer.translate(mirrorBuffer.width, 0);
    mirrorBuffer.scale(-1, 1);
    mirrorBuffer.image(video, 0, 0, mirrorBuffer.width, mirrorBuffer.height);
    mirrorBuffer.pop();
  }

  colorMode(RGB);
  let activeFade = lingerMode ? LINGER_FADE_ALPHA : spacebarIsPressed ? FADE_ALPHA : 0;
  background(0, 0, 0, activeFade);

  const { beat, pitch } = analyzeBeatAndPitch();
  burstEnergy = max(0, burstEnergy - 0.035);

  colorMode(HSB, 360, 100, 100);
  hueValue = (hueValue + 0.4 + beat * 24 + burstEnergy * 35) % 360;

  const basePitchHue = pitchToBaseHue(pitch);
  const pitchScale = lerp(1.38, 0.66, pitch);

  for (let i = 0; i < handLocal.length; i++) {
    let hand = handLocal[i];
    let sumZ = 0;

    if (hand.keypoints3D && hand.keypoints3D.length > 0) {
      for (let k = 0; k < hand.keypoints3D.length; k++) {
        sumZ += hand.keypoints3D[k].z;
      }
    }
    let avgZ =
      hand.keypoints3D && hand.keypoints3D.length > 0
        ? sumZ / hand.keypoints3D.length
        : -0.015;

    for (let j = 0; j < hand.keypoints.length; j++) {
      let keypoint = hand.keypoints[j];
      let mirroredX = width - keypoint.x;

      let depthSize = map(avgZ, bminSense, bmaxSense, bminSize, bmaxSize, true);
      let circleSize = depthSize * pitchScale + beat * BEAT_SIZE_BOOST + burstEnergy * 18;

      let flowOffset = sin(hueValue * (PI / 180)) * 45 + beat * 18;
      let finalHue = (basePitchHue + flowOffset) % 360;
      if (finalHue < 0) finalHue += 360;

      let sat = constrain(lerp(92, 68, pitch) + beat * 10, 0, 100);
      let bri = constrain(lerp(72, 100, pitch) + beat * 28 + burstEnergy * 15, 40, 100);

      noStroke();
      fill(finalHue, sat, bri);
      circle(mirroredX, keypoint.y, circleSize);

      if (beat > 0.18) {
        noFill();
        let softRingHue = (finalHue + 35) % 360;
        stroke(softRingHue, 52, 95, map(beat, 0.18, 1.0, 35, 195));
        strokeWeight(map(beat, 0.18, 1.0, 1.5, 3.2));
        circle(mirroredX, keypoint.y, circleSize + beat * 36);
      }

      if (burstEnergy > 0.05) {
        noFill();
        stroke((finalHue + 45) % 360, 75, 100, burstEnergy * 210);
        strokeWeight(1.5 + burstEnergy * 3);
        circle(mirroredX, keypoint.y, circleSize + (1 - burstEnergy) * 140 + 24);

        let rays = 8;
        for (let r = 0; r < rays; r++) {
          let angle = (TWO_PI / rays) * r + burstEnergy * 1.4;
          let distOut = (1 - burstEnergy) * 95 + 12;
          let bx = mirroredX + cos(angle) * distOut;
          let by = keypoint.y + sin(angle) * distOut;
          noStroke();
          fill((finalHue + r * 18) % 360, 80, 100, burstEnergy * 230);
          circle(bx, by, 6 + burstEnergy * 10);
        }
      }
    }
  }

  // Clearer HUD on left: Pitch meter + Beat pulse bar
  colorMode(HSB, 360, 100, 100);
  noStroke();
  fill(15, 90, 90);
  rect(8, height - 20, 10, 12);
  fill(195, 85, 98);
  rect(8, height - 118, 10, 12);
  fill(0, 0, 35);
  rect(10, height - 106, 6, 86);

  let markerY = height - 16 - pitch * 94;
  fill(pitchToBaseHue(pitch), 90, 100);
  stroke(0, 0, 100);
  strokeWeight(1.5);
  circle(13, markerY, 13);

  noStroke();
  fill(52, 80, 95);
  let barHeight = constrain(beat * 100, 0, 100);
  rect(26, height - barHeight, 10, barHeight);

  drawSoundButton();
}

function handTrack(results) {
  handLocal = results || [];
}

async function mousePressed() {
  const btn = getSoundButtonRect();
  if (isPointInRect(mouseX, mouseY, btn)) {
    await toggleMic();
  }
}

async function keyPressed() {
  if (key === ' ') {
    spacebarIsPressed = !spacebarIsPressed;
    print('Fade', spacebarIsPressed ? 'ON!' : 'OFF!');
  }

  if (key === 'm' || key === 'M') {
    await toggleMic();
  }

  if (key === 'l' || key === 'L') {
    lingerMode = !lingerMode;
    print('Linger mode', lingerMode ? 'ON' : 'OFF');
  }

  if (key === 'b' || key === 'B') {
    burstEnergy = 1.0;
    beatPulse = 1.0;
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (video) video.size(windowWidth, windowHeight);
  mirrorBuffer = createGraphics(windowWidth, windowHeight);
}