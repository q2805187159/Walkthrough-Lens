/**
 * RMS 音量电平（用户 Stage 2 指令 §2：每 100ms 广播音量波形）。
 *
 * rmsToDb：满刻度正弦 ≈ 0 dBFS；静音/极小信号钳位到 -60 下限。
 * levelFromDb：dBFS → 0..1 UI 电平（-60→0，0→1，线性，端点钳位）。
 */

export const DB_FLOOR = -60;

export function rmsToDb(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i]! * samples[i]!;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (rms <= 0) return DB_FLOOR;
  const db = 20 * Math.log10(rms);
  return Math.max(db, DB_FLOOR);
}

export function levelFromDb(db: number): number {
  if (db <= DB_FLOOR) return 0;
  if (db >= 0) return 1;
  return (db - DB_FLOOR) / -DB_FLOOR;
}
