// A qualidade escolhida é um teto. Quando o encoder atrasa, baixa um degrau de cada vez.
// Só tenta subir depois de um período de folga, sem alterar as preferências salvas.
export class VideoLoad {
  private level = 0
  private busy = 0
  private cool = 0
  private last = -Infinity
  private peers = 1

  check(now: number, busy: boolean, copies = 1) {
    const before = this.level
    if (copies !== this.peers) {
      this.peers = copies
      this.level = Math.max(this.level, this.floor())
    }
    if (now - this.last >= 900) {
      this.last = now
      this.busy = busy ? this.busy + 1 : 0
      this.cool = busy ? 0 : this.cool + 1
      if (this.busy >= 2 || this.cool >= 20) {
        this.level = Math.min(2, Math.max(this.floor(), this.level + (busy ? 1 : -1)))
        this.busy = this.cool = 0
      }
    }
    return this.level !== before
  }

  /** Fila da rede crescendo: primeiro reduz o envio comum. Se não bastar,
   * só a conexão congestionada volta ao controle de banda do RTP. */
  congested() {
    if (this.level === 2) return false
    this.level++
    this.busy = this.cool = 0
    return true
  }

  /** Duas ou mais codificações independentes (clientes antigos ou em recuperação). */
  private floor() {
    return this.peers >= 3 ? 2 : this.peers === 2 ? 1 : 0
  }

  limits(fps: number, bitrate: number, detail: boolean) {
    const lowerFps = this.level === 2 || (this.level === 1 && detail && fps > 30)
    const lowerSize = this.level === 2 || (this.level === 1 && !lowerFps)
    const scale = lowerSize ? Math.max(1, Math.sqrt(bitrate / (this.level === 2 ? 3_000_000 : 5_000_000))) : 1
    return {
      fps: lowerFps || (this.level > 0 && scale === 1) ? Math.min(30, fps) : fps,
      bitrate: Math.round((bitrate / (scale * scale)) * (lowerFps ? 0.7 : 1)),
      scale,
    }
  }
}
