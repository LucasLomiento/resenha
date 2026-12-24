// Ajustes pontuais no SDP *remoto* (o que chega do outro lado). Mexer no SDP
// local está sendo descontinuado pelo Chromium; no remoto é só texto que
// chegou pela rede.

const SCREEN_OPUS = {
  stereo: '1',
  'sprop-stereo': '1',
  maxaveragebitrate: '128000',
  useinbandfec: '1',
}

function mergeFmtp(existing: string, extra: Record<string, string>): string {
  const params = new Map<string, string>()
  for (const part of existing.split(';')) {
    const [key, value] = part.split('=')
    if (key?.trim()) params.set(key.trim(), (value ?? '').trim())
  }
  for (const [key, value] of Object.entries(extra)) params.set(key, value)
  return [...params].map(([k, v]) => (v ? `${k}=${v}` : k)).join(';')
}

/**
 * Pro áudio da tela (música, jogo, vídeo) sair em estéreo e com qualidade, o
 * lado que RECEBE precisa anunciar stereo=1 e um bitrate maior, só nas seções
 * (mids) do áudio da tela; a voz continua no padrão do Opus.
 *
 * Vale nos dois lados: quem assiste põe na própria descrição (senão o Chromium
 * decodifica em mono, mesmo chegando estéreo), e quem compartilha põe na que
 * recebe (pra quem assiste com versão antiga ainda receber no bitrate cheio).
 */
export function tuneScreenOpus(sdp: string, mids: Set<string>): string {
  if (mids.size === 0 || !sdp) return sdp
  return sdp
    .split(/(?=\r\nm=)/)
    .map((section) => {
      const mid = section.match(/\r\na=mid:(\S+)/)?.[1]
      if (!mid || !mids.has(mid)) return section
      const pt = section.match(/\r\na=rtpmap:(\d+) opus\/48000\/2/i)?.[1]
      if (!pt) return section
      const fmtp = new RegExp(`\\r\\na=fmtp:${pt} ([^\\r\\n]*)`)
      if (fmtp.test(section)) {
        return section.replace(fmtp, (_, existing: string) => `\r\na=fmtp:${pt} ${mergeFmtp(existing, SCREEN_OPUS)}`)
      }
      return section.replace(
        new RegExp(`(\\r\\na=rtpmap:${pt} [^\\r\\n]*)`),
        `$1\r\na=fmtp:${pt} ${mergeFmtp('', SCREEN_OPUS)}`,
      )
    })
    .join('')
}

/**
 * Até onde o controle de banda pode medir a conexão (kbps), em todas as seções. Sem um teto
 * escrito aqui, o WebRTC nunca testa acima de 5 Mbps: a tela em 1440p (12 Mbps) subia aos poucos e
 * levava uns 25 s pra chegar na qualidade certa. Não é quanto a tela gasta: isso continua sendo o
 * `maxBitrate` de cada envio. Vai no som também: o teto é da conexão inteira, e a última seção
 * aplicada sem ele apagava o que a do vídeo tinha acabado de pôr.
 */
export function tuneCeiling(sdp: string, maxKbps: number): string {
  if (!sdp || !(maxKbps > 0)) return sdp
  const extra = { 'x-google-max-bitrate': String(Math.round(maxKbps)) }
  return sdp
    .split(/(?=\r\nm=)/)
    .map((section) => {
      for (const [line, pt] of section.matchAll(/\r\na=rtpmap:(\d+) (?:VP8\/|VP9\/|H264\/|AV1\/|opus\/)\S+/gi)) {
        const fmtp = new RegExp(`\\r\\na=fmtp:${pt} ([^\\r\\n]*)`)
        section = fmtp.test(section)
          ? section.replace(fmtp, (_, existing: string) => `\r\na=fmtp:${pt} ${mergeFmtp(existing, extra)}`)
          : section.replace(line, `${line}\r\na=fmtp:${pt} ${mergeFmtp('', extra)}`)
      }
      return section
    })
    .join('')
}

/** Nome do stream do som da tela depois de separado da imagem (ver `splitScreenSound`). */
export const soundOf = (streamId: string) => `${streamId}-som`

/**
 * Separa o som da tela da imagem no sincronismo do WebRTC (que junta as faixas do mesmo stream), na
 * descrição de quem compartilha. O sincronismo dele se perde quando o som para por uns segundos
 * (jogo em silêncio, aparelho trocado) ou depois de um engasgo da rede, e aí vai segurando a imagem
 * até quase 1 s atrás do som. Soltas, cada uma toca assim que chega, com poucos ms de diferença.
 */
export function splitScreenSound(sdp: string, isScreen: (streamId: string) => boolean): string {
  return sdp
    .split(/(?=\r\nm=)/)
    .map((section) => {
      if (!section.startsWith('\r\nm=audio ')) return section
      return section.replace(/(\r\na=(?:ssrc:\d+ )?msid:)(\S+)/g, (line, head: string, id: string) => (isScreen(id) ? head + soundOf(id) : line))
    })
    .join('')
}

/** Mids das seções de áudio cujo stream (pelo `a=msid`) é desse tipo, numa descrição. */
export function audioMidsOf(sdp: string, wanted: (streamId: string) => boolean): Set<string> {
  const mids = new Set<string>()
  for (const section of sdp.split(/(?=\r\nm=)/)) {
    if (!section.startsWith('\r\nm=audio ')) continue
    const mid = section.match(/\r\na=mid:(\S+)/)?.[1]
    const streamId = section.match(/\r\na=msid:(\S+)/)?.[1]
    if (mid && streamId && wanted(streamId)) mids.add(mid)
  }
  return mids
}

// ---------- Família de IP dos candidatos (rota por IPv4 ou IPv6) ----------

export type IpFamily = 'ipv4' | 'ipv6'

/** Família de um endereço (null: nome `.local` do mDNS, que não sai da rede de casa, ou vazio). */
export function ipFamily(address: string | null | undefined): IpFamily | null {
  if (!address) return null
  if (address.includes(':')) return 'ipv6'
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(address) ? 'ipv4' : null
}

/** Família de um candidato ICE (a linha `candidate:...`, com ou sem o `a=` do SDP). */
export function candidateFamily(candidate: string): IpFamily | null {
  return ipFamily(candidate.replace(/^a=/, '').split(' ')[4])
}

/** Só os candidatos dessa família (e os `.local`) ficam no SDP. */
export function keepFamily(sdp: string, family: IpFamily): string {
  return sdp
    .split('\r\n')
    .filter((line) => {
      if (!line.startsWith('a=candidate:')) return true
      const of = candidateFamily(line)
      return of === null || of === family
    })
    .join('\r\n')
}
