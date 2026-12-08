// Sounds are synthesized with Web Audio so the bundle ships no audio assets.
let context = null

function audio() {
  try {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Context) return null
    context ??= new Context()
    if (context.state === 'suspended') void context.resume().catch(() => {})
    return context
  } catch {
    return null
  }
}

// A wooden piece set down on the board: a short filtered click plus a low body thump.
export function playPlace(capture = false) {
  const ctx = audio()
  if (!ctx) return
  try {
    const now = ctx.currentTime,
      length = Math.floor(ctx.sampleRate * 0.05),
      buffer = ctx.createBuffer(1, length, ctx.sampleRate),
      samples = buffer.getChannelData(0)
    for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 5
    const click = ctx.createBufferSource(),
      band = ctx.createBiquadFilter(),
      clickGain = ctx.createGain()
    click.buffer = buffer
    band.type = 'bandpass'
    band.frequency.value = capture ? 1700 : 1250
    band.Q.value = 1.4
    clickGain.gain.value = capture ? 0.9 : 0.65
    click.connect(band).connect(clickGain).connect(ctx.destination)
    const body = ctx.createOscillator(),
      bodyGain = ctx.createGain()
    body.type = 'sine'
    body.frequency.setValueAtTime(capture ? 230 : 180, now)
    body.frequency.exponentialRampToValueAtTime(70, now + 0.1)
    bodyGain.gain.setValueAtTime(0.0001, now)
    bodyGain.gain.exponentialRampToValueAtTime(capture ? 0.55 : 0.4, now + 0.004)
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12)
    body.connect(bodyGain).connect(ctx.destination)
    click.start(now)
    body.start(now)
    body.stop(now + 0.14)
  } catch {
    /* Sound is decoration; never let it break a move. */
  }
}

const endings = {
  win: [523.25, 659.25, 783.99, 1046.5],
  lose: [392, 329.63, 261.63],
  draw: [440, 440],
}

export function playOutcome(outcome) {
  const ctx = audio(),
    notes = endings[outcome]
  if (!ctx || !notes) return
  try {
    const now = ctx.currentTime
    notes.forEach((frequency, index) => {
      const start = now + index * 0.13,
        tone = ctx.createOscillator(),
        gain = ctx.createGain()
      tone.type = outcome === 'win' ? 'triangle' : 'sine'
      tone.frequency.value = frequency
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)
      tone.connect(gain).connect(ctx.destination)
      tone.start(start)
      tone.stop(start + 0.5)
    })
  } catch {
    /* ignore */
  }
}
