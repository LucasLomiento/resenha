import type { VideoCodec } from './settings.svelte'

export type EncoderKind = 'nvenc' | 'cpu' | 'hardware' | 'unknown'

/** O Chromium pode omitir os dois campos. Limitação por CPU não identifica o encoder. */
export function encoderKind(stats: { powerEfficientEncoder?: boolean; encoderImplementation?: string }): EncoderKind {
  const name = stats.encoderImplementation ?? ''
  if (/nvenc/i.test(name)) return 'nvenc'
  if (stats.powerEfficientEncoder === true || /vaapi|videotoolbox|qsv|hardware/i.test(name)) return 'hardware'
  if (stats.powerEfficientEncoder === false || /libaom|libvpx|openh264|libx264|software|svt-av1/i.test(name)) return 'cpu'
  return 'unknown'
}

export function videoRate(codec: VideoCodec, height: number, bitrate: number) {
  return codec === 'H264' && height === 1440 ? 18_000_000 : bitrate
}
