// Tiny synthesised soundscape: no audio files needed.
export function createAudio() {
  let ctx = null, master, windGain, grindGain, windFilter;
  let wanted = false; // should sound be playing (in a game, tab visible)?

  function init() {
    wanted = true;
    if (ctx) return ctx.resume();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.6;
    master.connect(ctx.destination);

    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noise;
    windSrc.loop = true;
    windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 350;
    windGain = ctx.createGain();
    windGain.gain.value = 0;
    windSrc.connect(windFilter).connect(windGain).connect(master);
    windSrc.start();

    const grindSrc = ctx.createBufferSource();
    grindSrc.buffer = noise;
    grindSrc.loop = true;
    grindSrc.playbackRate.value = 0.7;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2600;
    bp.Q.value = 2.5;
    grindGain = ctx.createGain();
    grindGain.gain.value = 0;
    grindSrc.connect(bp).connect(grindGain).connect(master);
    grindSrc.start();
  }

  function update({ speed = 0, grinding = false }) {
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    windGain.gain.setTargetAtTime(0.05 + Math.min(1, speed / 25) * 0.12, t, 0.2);
    windFilter.frequency.setTargetAtTime(300 + speed * 25, t, 0.2);
    grindGain.gain.setTargetAtTime(grinding ? 0.35 : 0, t, 0.05);
  }

  function tone(freqs, { type = 'triangle', dur = 0.14, gap = 0.09, vol = 0.25, glide = 0 } = {}) {
    if (!ctx) return;
    freqs.forEach((f, i) => {
      const t = ctx.currentTime + i * gap;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f, t);
      if (glide) o.frequency.exponentialRampToValueAtTime(f * glide, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.02);
    });
  }

  /** Fade everything out and pause the audio device (back in the lobby, or the tab is hidden). */
  function silence() {
    wanted = false;
    if (!ctx) return;
    const t = ctx.currentTime;
    windGain.gain.setTargetAtTime(0, t, 0.05);
    grindGain.gain.setTargetAtTime(0, t, 0.02);
    setTimeout(() => { if (!wanted) ctx.suspend(); }, 300); // after the fade, unless a game started meanwhile
  }

  return {
    init,
    update,
    silence,
    cut: () => tone([523, 659, 784, 1046], { dur: 0.18 }),
    lost: () => tone([420], { type: 'sawtooth', dur: 0.6, vol: 0.15, glide: 0.3 }),
    otherCut: () => tone([330, 247], { dur: 0.12, vol: 0.08 }),
    loot: () => tone([880, 1320], { type: 'sine', dur: 0.1, gap: 0.06, vol: 0.2 }),
    beep: (high) => tone([high ? 880 : 440], { type: 'square', dur: 0.12, vol: 0.08 }),
  };
}
