/**
 * Engine sounds, synthesised with the Web Audio API (no audio files, so the page still runs from
 * disk): the main engine is a low rumble that spools up and down, the maneuvering thrusters a
 * sharp gas hiss that starts and stops with every frame they fire, and every laser pulse a zap
 * that falls in pitch.
 */

/** Volume of the main engine at full thrust. */
const MAIN_VOLUME = 0.7;
/** Volume of one maneuvering thruster; several together add up as their square root. */
const THRUSTER_VOLUME = 0.16;
/** Time constants, seconds, with which the sounds follow the engines. */
const MAIN_ATTACK = 0.12;
const MAIN_RELEASE = 0.35;
const THRUSTER_ATTACK = 0.006;
const THRUSTER_RELEASE = 0.03;
/** Cutoff of the main engine's rumble while it fires and while it dies away, Hz. */
const MAIN_CUTOFF_ON = 340;
const MAIN_CUTOFF_OFF = 80;
/** Length of the looped noise, seconds: long enough that the loop cannot be heard. */
const NOISE_SECONDS = 4;
/** Peak volume of the crash, and the time constant, seconds, with which it dies away. */
const CRASH_VOLUME = 1.2;
const CRASH_DECAY = 0.6;
/** The crash's rumble starts this bright and darkens towards CRASH_CUTOFF_END, Hz. */
const CRASH_CUTOFF_START = 2500;
const CRASH_CUTOFF_END = 60;
/** A laser pulse: its pitch falls from the first to the second, Hz, within its length, seconds. */
const LASER_START_HZ = 2400;
const LASER_END_HZ = 180;
const LASER_SECONDS = 0.14;
const LASER_VOLUME = 0.16;
/** The pitch of the alien bases' lasers, next to the ship's. */
const ALIEN_LASER_PITCH = 0.45;
/** They fire so fast that not every pulse is heard: the least time between two that are, seconds. */
const ALIEN_LASER_INTERVAL = 0.09;
/** Each pulse's pitch differs at random by up to this fraction, so a burst does not sound mechanical. */
const LASER_PITCH_SPREAD = 0.06;
/** The collision alarm: two short tones, Hz, each this long, seconds. */
const ALARM_TONES = [980, 740];
const ALARM_TONE_SECONDS = 0.09;
const ALARM_VOLUME = 0.14;
/** It repeats after this fraction of the time left to the impact, within these limits, seconds. */
const ALARM_INTERVAL_FRACTION = 1 / 20;
const ALARM_MIN_INTERVAL = 0.3;
const ALARM_MAX_INTERVAL = 3;

export class EngineSound {
  muted = false;

  private context?: AudioContext;
  private master!: GainNode;
  private mainGain!: GainNode;
  private mainFilter!: BiquadFilterNode;
  private thrusterGain!: GainNode;
  private mainOn = false;
  private thrusters = 0;
  private lastAlarm = -Infinity;
  private lastAlienLaser = -Infinity;

  constructor() {
    // A tab in the background stops the game loop, so it must stop the sound too.
    document.addEventListener('visibilitychange', () => {
      if (!this.context) return;
      if (document.hidden) void this.context.suspend();
      else void this.context.resume();
    });
  }

  /** Browsers start audio only from a user gesture, so call this on every key press. */
  unlock(): void {
    if (!this.context) this.build();
    if (this.context!.state === 'suspended' && !document.hidden) void this.context!.resume();
  }

  toggleMute(): void {
    this.muted = !this.muted;
    if (this.context) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.context.currentTime, 0.02);
  }

  /** Follows this frame's engines: whether the main engine fires, and how many thrusters do. */
  update(mainOn: boolean, thrusters: number): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    if (mainOn !== this.mainOn) {
      this.mainOn = mainOn;
      const tau = mainOn ? MAIN_ATTACK : MAIN_RELEASE;
      this.mainGain.gain.setTargetAtTime(mainOn ? MAIN_VOLUME : 0, now, tau);
      this.mainFilter.frequency.setTargetAtTime(mainOn ? MAIN_CUTOFF_ON : MAIN_CUTOFF_OFF, now, tau);
    }
    if (thrusters !== this.thrusters) {
      const tau = thrusters > this.thrusters ? THRUSTER_ATTACK : THRUSTER_RELEASE;
      this.thrusters = thrusters;
      this.thrusterGain.gain.setTargetAtTime(THRUSTER_VOLUME * Math.sqrt(thrusters), now, tau);
    }
  }

  /**
   * Call every frame while a collision is ahead, with the real seconds left to it: beeps, faster
   * the closer it is.
   */
  alarm(secondsLeft: number): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    const interval = Math.min(ALARM_MAX_INTERVAL, Math.max(ALARM_MIN_INTERVAL, secondsLeft * ALARM_INTERVAL_FRACTION));
    if (now < this.lastAlarm + interval) return;
    this.lastAlarm = now;
    const end = now + ALARM_TONES.length * ALARM_TONE_SECONDS;
    const oscillator = context.createOscillator();
    oscillator.type = 'square';
    ALARM_TONES.forEach((hz, n) => oscillator.frequency.setValueAtTime(hz, now + n * ALARM_TONE_SECONDS));
    // Short ramps at both ends, or it would click.
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(ALARM_VOLUME, now + 0.005);
    gain.gain.setValueAtTime(ALARM_VOLUME, end - 0.01);
    gain.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(gain).connect(this.master);
    oscillator.start(now);
    oscillator.stop(end);
  }

  /** Plays one pulse of the ship's lasers, or, deeper, of an alien base's. */
  laser(alien = false): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    if (alien) {
      if (now < this.lastAlienLaser + ALIEN_LASER_INTERVAL) return;
      this.lastAlienLaser = now;
    }
    const end = now + LASER_SECONDS;
    const pitch = (alien ? ALIEN_LASER_PITCH : 1) * (1 + LASER_PITCH_SPREAD * (Math.random() * 2 - 1));
    const gain = context.createGain();
    // A short ramp at the start, or it would click.
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(LASER_VOLUME, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, end);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 5000;
    filter.connect(gain).connect(this.master);
    // Two voices slightly out of tune, for a buzzing edge.
    for (const detune of [1, 1.015]) {
      const oscillator = context.createOscillator();
      oscillator.type = 'sawtooth';
      oscillator.frequency.setValueAtTime(LASER_START_HZ * pitch * detune, now);
      oscillator.frequency.exponentialRampToValueAtTime(LASER_END_HZ * pitch * detune, end);
      oscillator.connect(filter);
      oscillator.start(now);
      oscillator.stop(end);
    }
  }

  /** Cuts every engine and plays the ship breaking up. */
  crash(): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    this.mainOn = false;
    this.thrusters = 0;
    this.mainGain.gain.setTargetAtTime(0, now, 0.01);
    this.thrusterGain.gain.setTargetAtTime(0, now, 0.01);
    this.explosion();
  }

  /** Plays a bang that dies into a deep rumble; size, 1 for the ship's, scales how loud and how long. */
  explosion(size = 1): void {
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(CRASH_CUTOFF_START, now);
    filter.frequency.exponentialRampToValueAtTime(CRASH_CUTOFF_END, now + 4 * CRASH_DECAY * size);
    const gain = context.createGain();
    gain.gain.setValueAtTime(CRASH_VOLUME * size, now);
    gain.gain.setTargetAtTime(0, now, CRASH_DECAY * size);
    const source = context.createBufferSource();
    source.buffer = this.noise(true);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(now);
    source.stop(now + NOISE_SECONDS);
  }

  private build(): void {
    const context = (this.context = new AudioContext());
    const compressor = context.createDynamicsCompressor();
    compressor.connect(context.destination);
    this.master = context.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(compressor);

    // Main engine: brown noise, low-passed into a rumble, over a low hum that wavers a little.
    this.mainGain = context.createGain();
    this.mainGain.gain.value = 0;
    this.mainGain.connect(this.master);
    this.mainFilter = context.createBiquadFilter();
    this.mainFilter.type = 'lowpass';
    this.mainFilter.frequency.value = MAIN_CUTOFF_OFF;
    this.mainFilter.Q.value = 1.5;
    this.mainFilter.connect(this.mainGain);
    this.loop(this.noise(true)).connect(this.mainFilter);

    const hum = context.createOscillator();
    hum.type = 'triangle';
    hum.frequency.value = 43;
    const waver = context.createOscillator();
    waver.frequency.value = 5.5;
    const waverDepth = context.createGain();
    waverDepth.gain.value = 1.5;
    waver.connect(waverDepth).connect(hum.frequency);
    const humGain = context.createGain();
    humGain.gain.value = 0.35;
    hum.connect(humGain).connect(this.mainFilter);
    hum.start();
    waver.start();

    // Maneuvering thrusters: white noise, band-passed into a hiss of escaping gas.
    this.thrusterGain = context.createGain();
    this.thrusterGain.gain.value = 0;
    this.thrusterGain.connect(this.master);
    const highpass = context.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 1500;
    const lowpass = context.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 7000;
    this.loop(this.noise(false)).connect(highpass).connect(lowpass).connect(this.thrusterGain);
  }

  /** NOISE_SECONDS of white noise, or of brown (integrated white) noise, which is deeper. */
  private noise(brown: boolean): AudioBuffer {
    const context = this.context!;
    const buffer = context.createBuffer(1, NOISE_SECONDS * context.sampleRate, context.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.5;
      } else {
        data[i] = white;
      }
    }
    // Brown noise wanders, so its ends differ: tilt it to meet itself, or the loop would click.
    const tilt = (data[data.length - 1] - data[0]) / (data.length - 1);
    for (let i = 0; i < data.length; i++) data[i] -= tilt * i;
    return buffer;
  }

  private loop(buffer: AudioBuffer): AudioBufferSourceNode {
    const source = this.context!.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start();
    return source;
  }
}
