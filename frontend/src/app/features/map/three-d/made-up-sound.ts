/** Loudness of the loudspeaker (0 to 1) for a level: only an idea of it, not the real one. */
export const loudness = (level: number | null): number => level === null || level < 35 ? 0 : Math.min(.9, 10 ** ((level - 88) / 28));

/** A rumble that grows with the calculated level. Nobody recorded it: the page says so. */
export class MadeUpSound {
  private audio: AudioContext | null = null;
  private volume!: GainNode;
  private tone!: BiquadFilterNode;

  /** Only after a click: browsers refuse it otherwise. */
  start(): void {
    if (this.audio) return;
    const audio = this.audio = new AudioContext(), length = audio.sampleRate * 4;
    const buffer = audio.createBuffer(1, length, audio.sampleRate), data = buffer.getChannelData(0);
    for (let i = 0, last = 0; i < length; i++) { last = (last + .02 * (Math.random() * 2 - 1)) / 1.02; data[i] = last * 3.2; }
    const source = new AudioBufferSourceNode(audio, { buffer, loop: true });
    this.tone   = new BiquadFilterNode(audio, { type: 'lowpass', frequency: 400 });
    this.volume = new GainNode(audio, { gain: 0 });
    source.connect(this.tone).connect(this.volume).connect(audio.destination);
    source.start();
  }

  /** Null: silent, without saying that the place is. */
  play(level: number | null): void {
    if (!this.audio) return;
    this.volume.gain.setTargetAtTime(loudness(level), this.audio.currentTime, .25);
    this.tone.frequency.setTargetAtTime(250 + Math.max(0, (level ?? 0) - 40) * 45, this.audio.currentTime, .25);
  }

  stop(): void { void this.audio?.close(); this.audio = null; }
}
