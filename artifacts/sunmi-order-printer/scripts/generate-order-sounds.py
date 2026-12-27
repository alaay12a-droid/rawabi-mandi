"""Regenerates the bundled order-alert presets (bell / short / long) offline.
Pure numpy + wave; no external services. 'strong' reuses assets/audio/alert.wav."""
import wave, numpy as np, os
SR = 44100
out = os.path.join(os.path.dirname(__file__), '..', 'assets', 'audio', 'orders')
def save(name, x):
    x = x / max(1e-9, np.max(np.abs(x))) * 0.9
    with wave.open(os.path.join(out, name), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((x * 32767).astype('<i2').tobytes())
def t(d): return np.linspace(0, d, int(SR * d), endpoint=False)
def bell(f, d, decay):
    x = t(d)
    s = sum(a * np.sin(2*np.pi*f*m*x) for m, a in [(1,1),(2.0,.5),(2.76,.35),(5.4,.2)])
    return s * np.exp(-decay * x) * np.minimum(1, x / 0.004)
def tone(f, d, vol=1):
    x = t(d); env = np.minimum(1, x/0.01) * np.minimum(1, (d-x)/0.03)
    return vol * np.sin(2*np.pi*f*x) * env
def place(parts, total):
    y = np.zeros(int(SR*total))
    for start, p in parts:
        i = int(SR*start); y[i:i+len(p)] += p[:len(y)-i]
    return y
save('bell.wav', place([(0, bell(880, 1.6, 3.2)), (0.9, bell(880, 1.6, 3.2))], 2.5))
save('short.wav', place([(0, tone(1200, .18)), (.28, tone(1200, .18))], .5))
save('long.wav', place([(0, tone(660,.4)), (.5, tone(880,.4)), (1.0, tone(1100,.4)), (1.6, tone(880,.4)), (2.1, tone(1100,.7))], 2.9))
