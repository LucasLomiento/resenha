# Resenha

> **Só quer instalar e usar?** Veja o site, com as novidades e os downloads: **[lucaslomiento.github.io/resenha](https://lucaslomiento.github.io/resenha/)**. Ou baixe em [Releases](https://github.com/LucasLomiento/resenha/releases/latest) e siga o [INSTALAR.md](INSTALAR.md).

O site fica em `site/` (`node site/build.mjs` gera em `site/dist`), em português, inglês e espanhol, e é publicado pelo `.github/workflows/site.yml` a cada mudança e depois de cada release.

Um app no estilo do Discord: vários servidores com canais, cargos e moderação, mensagens privadas, amigos, chat com imagens, arquivos e mensagens de voz (MP3), call de voz, câmera e compartilhamento de tela até 1440p a 60 fps com áudio, e um mapa compartilhado em cada servidor. O áudio da tela **não leva junto a voz da call**. Voz e tela vão direto entre os aparelhos (P2P), e o Cloudflare só cuida das contas, do chat e de apresentar as pessoas umas às outras (a não ser na sala que o dono marca "pelo Cloudflare", onde a mídia passa pelo TURN e pelo SFU dele). Tem app pra Linux, Windows e Android.

## Como funciona

```
 app (Linux, Windows, Android)                 Cloudflare (Worker + Durable Objects com SQLite)
 ├─ HTTP (login, perfil, anexos) ─── HTTPS ─▶  Worker ─▶ Directory: contas, sessões, servidores, convites, amigos
 ├─ 1 WebSocket por servidor ──────── WSS ──▶  Guild (um por servidor): canais, cargos, mensagens, voz
 ├─ 1 WebSocket pessoal ───────────── WSS ──▶  Home (um por pessoa): DMs, amigos, status
 │                                              └─▶ Conversation (uma por DM): mensagens e chamada
 └─ voz, câmera e tela ── WebRTC P2P direto ──▶ outros aparelhos
                          (sala marcada "pelo Cloudflare": TURN e SFU do Cloudflare)
```

Os detalhes (e as regras de segurança do servidor) estão em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

- **server/**: Worker e quatro Durable Objects. Eles são pedidos com a dica de região da América do Sul (`server/src/stubs.ts`), mas eles rodam nos EUA (nas análises do Cloudflare aparecem Miami, Chicago, Nova York e Atlanta). Os WebSockets usam hibernação: parado, não gasta nada.
- **Permissões** no modelo do Discord: cargos com hierarquia, exceções por canal e por categoria, castigo, expulsão, banimento e registro de auditoria. Tudo é conferido no servidor (o cálculo fica em `shared/permissions.ts`).
- **Mensagens**: resposta, menções (pessoa, cargo, @everyone), reações, fixadas, busca sem acento (FTS5), contagem de não lidas e menções, e prévia de link buscada pelo servidor (quem lê nunca acessa o site do link). Blocos de código com a linguagem ganham cores ([highlight.js](https://highlightjs.org), carregado só quando aparece o primeiro bloco) e botão de copiar.
- **Enquetes** nos canais: de 2 a 10 opções, uma resposta ou várias, prazo opcional e votos abertos. A pergunta é o texto da mensagem, e fechar no prazo não usa alarme (ver "Enquetes" na ARQUITETURA).
- **Apertar pra falar**: uma tecla global que abre o microfone só enquanto está apertada, pelos binds do Hyprland ou pelo portal de atalhos do Wayland (onde o sistema não avisa a tecla subindo, a opção não aparece).
- **Perfil personalizado** (o "Nitro" de graça): banner e foto que podem ser animados, tema do cartão em duas cores, pronomes, moldura do avatar, efeito no cartão e nome com fonte e efeito. Molduras, efeitos e fontes vêm embutidos no app; o servidor guarda só os ids (`server/src/style.ts`).
- **Anexos** (`server/src/files.ts`): ficam no SQLite do servidor/conversa, em pedaços de 1 MB, até 25 MB por arquivo, com teto de espaço pra plataforma inteira.
- **Mensagem de voz** (`app/src/renderer/lib/voice-note.ts`): o app grava com o MediaRecorder (WebM/Opus, leve enquanto grava), no fim decodifica e converte pra MP3 mono a 64 kbps num worker (LAME em JavaScript, `@breezystack/lamejs`, LGPL-3.0) e manda como anexo comum (`audio/mpeg`, nome `mensagem-de-voz-…mp3`). O servidor não sabe que é voz. A onda do player é calculada no app, só quando o áudio aparece na tela.
- **Idiomas** (`docs/I18N.md`): português, inglês e espanhol, trocados em Configurações → Aplicativo sem reiniciar. O automático segue o sistema. Os textos ficam em catálogos por área (`app/src/renderer/lib/i18n`), e a checagem de tipos acusa chave faltando em qualquer idioma. O servidor responde em português e o app traduz na hora de mostrar.
- **Mapa** (`app/src/renderer/ui/map`): um por servidor, com a mesma vista pra todo mundo, cursores e marcadores ao vivo. Desenhado com o [MapLibre GL](https://maplibre.org) e os mapas grátis do [OpenFreeMap](https://openfreemap.org) (© OpenMapTiles, dados do © OpenStreetMap); a busca de endereço é do Nominatim (OpenStreetMap). Sem chave de API. Pra satélite e Street View, "Abrir no Google Maps".
- **Bot do Spotify** (`app/src/main/spotify.ts`, `app/src/renderer/lib/music.svelte.ts`): quem põe o bot roda o [librespot](https://github.com/librespot-org/librespot) como o aparelho "Resenha" do Spotify Connect; o som cru vem por um FIFO, no ritmo em que toca, e vai pra call como uma faixa à parte (cada um no seu volume). Os controles vão pela Web API do Spotify, e os pedidos de quem está na call chegam ao dono do bot por um canal de dados P2P. Precisa de Premium de quem põe o bot e de um app dele no Spotify (o painel mostra como criar): a Web API vai por esse app, e o librespot entra com o login do app de computador do Spotify.
- **app/**: Electron + Svelte 5. Cada pessoa da call tem uma `RTCPeerConnection` própria (`src/renderer/lib/peer.ts`, com "perfect negotiation"); a mesma call serve pro canal de voz e pra chamada privada. A tela só é enviada pra quem clica em **Assistir**.
- **mobile/**: o app de Android (Capacitor 8), com a mesma interface do computador, uma tela de cada vez (`npm -w app run build:mobile` e depois `npx cap sync android` em `mobile/`). O APK sai no site e nas Releases, assinado com a chave do Resenha. Os avisos chegam pelo Firebase Cloud Messaging (o servidor precisa do secret `FCM_SERVICE_ACCOUNT`, ver `docs/OPERACAO.md`), e na call um serviço em primeiro plano segura o microfone com a tela apagada. O que o celular não faz não aparece: compartilhar a tela, rabiscar, pôr o Spotify e escolher a saída do som. Detalhes em "Celular" no `docs/ARQUITETURA.md`.
- **shared/**: os tipos das mensagens trocadas entre o app e o servidor, e o cálculo de permissões.

### Áudio da tela sem a voz da call

- **Linux**: o [venmic](https://github.com/Vencord/venmic) (o mesmo do Vesktop) cria no PipeWire um microfone virtual, `vencord-screen-share`, com o som de todos os apps. Fica de fora o processo "Audio Service" do Chromium, que é por onde sai **todo** o som do Resenha. O código está em `app/src/main/screen-audio-linux.ts`.
- **Windows 10 22H2+ e 11**: o processo principal entrega `loopbackWithoutChrome`, que é o som do sistema menos o processo do app (WASAPI process loopback). Em Windows mais antigo cai pro loopback comum, e o app avisa que a voz da call vai junto. Esse caminho ainda não foi testado num Windows de verdade.

### Atraso

- P2P direto. A sinalização passa por um Durable Object nos EUA (só pra apresentar as pessoas; a mídia não passa por ele).
- Escolha **30 ou 60 fps** antes de compartilhar ou no painel **Ao vivo**. Em Fluidez, o app reduz primeiro a resolução quando o computador fica sobrecarregado. Em Nitidez, tenta reduzir os quadros por segundo primeiro.
- Em sala direta, o Resenha codifica a tela uma vez e envia os mesmos dados a cada espectador compatível. Com NVIDIA NVENC no Wayland, isso vale desde o primeiro espectador. Com WebCodecs, vale a partir do segundo.
- Em **Configurações → Voz e vídeo → Avançado**, Auto prefere H.264 no NVENC e no grupo P2P, e VP9 no envio individual por RTP. Também dá pra escolher AV1. O painel **Ao vivo** mostra o encoder quando identificado e avisa quando a CPU está codificando.
- Os limites de vídeo são 4 Mbps em 720p, 8 Mbps em 1080p e 12 Mbps em 1440p. Em 1440p com H.264 o limite sobe para 18 Mbps.
- A prévia da própria tela pausa quando a janela perde o foco. A transmissão continua. No Wayland, **Só para quem assiste** vem ligado para que os rabiscos apareçam nos players sem abrir uma camada sobre o jogo. Dá pra mudar antes de compartilhar ou em **Ao vivo**.
- O áudio da tela vai em Opus estéreo a 128 kbps.
- O player mostra estatísticas: resolução, fps, bitrate, codec, ping e buffer.

No teste local (duas instâncias no mesmo PC), o atraso de ponta a ponta medido quadro a quadro ficou em torno de **15–25 ms**. Entre casas, some a isso o ping entre vocês.

## Rodar local

```bash
npm install                    # instala tudo e baixa o Electron
npm run dev:server             # Worker em http://127.0.0.1:8787 (crie server/.dev.vars, abaixo)
VITE_DEFAULT_SERVER=http://127.0.0.1:8787 npm run dev:app   # app com hot reload, no servidor local
```

`server/.dev.vars`:

```
FILE_SECRET=qualquer-coisa-local
```

O servidor do app vem do build: `VITE_DEFAULT_SERVER`, e sem ela vale o de produção. A primeira conta criada vira a dona da plataforma (painel de administração). As outras entram com convite de algum servidor, ou pelo cadastro aberto, se ele estiver ligado. Pra abrir uma segunda instância com outra conta no mesmo PC: `RESENHA_PROFILE=b npm -w app run start`.

## Colocar no ar (Cloudflare)

Já está no ar em **https://resenha.lucaslomiento.workers.dev**. Pra refazer do zero em outra conta:

```bash
cd server
npx wrangler login                                   # abre o navegador
npx wrangler deploy                                  # mostra a URL *.workers.dev
openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put FILE_SECRET
```

**TURN (opcional).** É o relay das salas marcadas "pelo Cloudflare" (útil quando a rede de alguém bloqueia a conexão direta, o que é comum com CGNAT). Sala direta não usa: lá tudo é P2P. Pra ativar:

1. No painel do Cloudflare, vá em **Realtime → TURN Server** e crie uma chave.
2. Rode:

   ```bash
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```

Sem essas duas variáveis o app usa só STUN e a sala pelo Cloudflare vai direto (avisando). O TURN tem 1000 GB grátis por mês, dividido com o SFU; só as salas pelo Cloudflare gastam.

**Cadastro aberto com anti-robô (opcional).** Por padrão só entra quem tem convite. Pra deixar qualquer pessoa criar conta:

1. No painel do Cloudflare, vá em **Turnstile**, crie um widget e coloque o domínio do Worker.
2. Ponha a chave do site em `TURNSTILE_SITE_KEY` (no `wrangler.jsonc`) e a secreta com `npx wrangler secret put TURNSTILE_SECRET`.
3. No app, a dona da plataforma liga em Configurações → Plataforma.

## Lançar uma versão nova

Quem gera os pacotes é o GitHub Actions (`.github/workflows/release.yml`), e os apps instalados se atualizam sozinhos a partir das Releases (electron-updater):

1. Suba a versão em `app/package.json` e escreva o `RELEASE_NOTES.md`.
2. Faça o commit e rode `git tag vX.Y.Z && git push origin main vX.Y.Z`.
3. O Actions gera o `.pacman`, o AppImage, o instalador do Windows, o `.zip` e o APK do Android (assinado com a chave do Resenha), junta tudo numa release e publica.

Formatos que se atualizam pelo app:
- **Instalador do Windows (NSIS):** o electron-updater instala sozinho.
- **AppImage:** o electron-updater instala sozinho.
- **`.pacman`:** a gente instala (`app/src/main/updater.ts`). Primeiro tenta o `pkexec`, que funciona quando há agente do polkit (KDE, Omarchy). Sem agente, abre um terminal com `sudo`. O `pkexec`, o terminal e a reabertura do app saem pelo `systemd-run --user`: o `app.relaunch()` do Electron abre o app com a trava "no new privileges" do Linux, e com ela o `pkexec` e o `sudo` não funcionam (a atualização seguinte fechava o app sem instalar).

O `.zip` do Windows não se atualiza. O app de Android procura APK novo nas Releases (ao abrir e a cada 6 horas), avisa e abre o download no navegador: a pessoa instala por cima.

O app procura versão nova ao abrir e a cada 30 minutos, baixa sozinho quando não está em call e mostra um aviso no canto (e um aviso do sistema, se a janela estiver fora de foco) quando dá pra reiniciar e atualizar. Quem reinicia pra atualizar no meio de uma call vê, ao abrir, uma pílula oferecendo voltar pra mesma sala ("Reconectar"), com o mesmo mudo/ensurdecido (`client.installUpdate` manda a sala pro processo principal, que grava `rejoin.json` na pasta do app na hora, antes de fechar pra instalar; vale 10 minutos e uma vez só; ligação privada só volta se a outra pessoa continua nela). Tela e câmera não voltam: o seletor de tela precisa de clique.

Pra gerar localmente:

```bash
cd app
VITE_DEFAULT_SERVER=https://resenha.lucaslomiento.workers.dev npm run dist:arch      # .pacman
VITE_DEFAULT_SERVER=... npm run dist:appimage                                        # AppImage
VITE_DEFAULT_SERVER=... npm run dist:win:zip                                         # Windows .zip (o instalador precisa do wine no Linux)
```

## Atalhos globais e linha de comando

Os atalhos de Configurações → Atalhos são registrados no sistema: direto no Windows e no X11, e pelo portal `GlobalShortcuts` no Wayland (KDE, GNOME). No Wayland o app fala com o portal sozinho pelo D-Bus (`app/src/main/portal-shortcuts.ts`, com o `dbus-next`), sem o portal do Chromium: o do Chromium pula o `BindShortcuts` quando o `ListShortcuts` já devolve os atalhos, e desde o xdg-desktop-portal-kde 6.7.4 o atalho só fica ativo com `BindShortcuts` na sessão atual (no KDE funcionava só na primeira vez). Aqui o bind é feito toda vez que o app abre, como o KeePassXC faz. O id de cada atalho leva a tecla (`toggle-mute@CTRL+SHIFT+M`): trocar a tecla vira um atalho novo, que o KDE pede pra confirmar uma vez. O portal pede o nome do app (`Registry.Register`), que precisa de um `.desktop` instalado com esse nome (`resenha.desktop`, que o pacote instala).

No **Hyprland** o portal registra o atalho mas não liga tecla nenhuma, então o app cria os binds sozinho (`app/src/main/hyprland.ts`): ao abrir, faz `hl.bind(teclas, hl.dsp.event("resenha:<ação>"))` pelo `hyprctl eval` e escuta esses eventos no socket2 do Hyprland. Os binds têm a descrição "Resenha: …" (aparecem na lista de atalhos do Omarchy), voltam sozinhos quando a config recarrega e saem quando o app fecha. Tecla que a sua config já usa fica de fora, e a página de atalhos avisa.

Pra ligar de outro jeito (ou noutro lugar), o app também aceita a ação pela linha de comando:

```
resenha --action=toggle-mute      # também: toggle-deafen, toggle-share, leave-call, show-window
```

Com o Resenha aberto, esse comando só manda a ação pra janela que já está rodando.

## Testes

```bash
npm test                       # servidor: contas, servidores, permissões, moderação, mensagens, DMs, chamadas, migração da 0.5
npm -w app run typecheck
npm -w app run test:ui         # formatação das mensagens, buscas, convite, janela, tradução dos erros do servidor
npm -w app run test:mic        # processador do microfone (RNNoise + limiar), no Node, sem áudio
npm -w app run e2e             # duas instâncias escondidas do app contra o servidor local
npm -w app run e2e:group       # três instâncias locais, dois espectadores e um encoder
npm -w app run e2e:details     # as coisas miúdas da interface (login, menus, Ctrl+K, convite, janela), em menos de um minuto
npm -w app run test:android    # o app de Android num emulador (ou celular no adb) contra o servidor local
```

O `test:android` precisa do JDK e do SDK do Android (o cabeçalho de `app/test/android.mjs` diz onde procura) e de um aparelho no `adb devices`.

O e2e faz o fluxo inteiro: cadastro, convite, chat, anexo, call P2P, indicador de fala, transmissão de tela e medição do atraso. O microfone e a tela são falsos: um oscilador e um canvas com o horário codificado em pixels. Por padrão ele roda em 720p e **sem** o áudio da tela. Duas variáveis ligam o resto:

- `RESENHA_E2E_AUDIO=1`: liga o venmic e confere no grafo do PipeWire que o áudio da tela pega os outros apps, mas não o próprio Resenha. **Atenção:** isso religa as saídas dos apps que estão tocando (Spotify, Discord…) e pode fazer o som do PC engasgar enquanto roda.
- `RESENHA_E2E_FULL=1`: transmite em 1440p, com duas codificações pesadas na CPU.
- `RESENHA_SHOTS=pasta`: salva capturas da interface.

Com NVIDIA e GStreamer, `npm -w app run e2e:nvenc` usa uma fonte de teste a 1440p60 e dois espectadores locais. Para testar AV1, rode `TEST_CODEC=AV1 npm -w app run e2e:nvenc`. Os testes usam o encoder real sem capturar o desktop.

O e2e abre o app em português (`LANGUAGE=pt_BR`), troca pra inglês e espanhol, passa pelas configurações, pelas do servidor e pelo início em cada um, e falha se sobrar texto em português na tela.

## Limites conhecidos

- **P2P** ainda precisa de upload por espectador (até 18 Mbps de vídeo por pessoa em 1440p com H.264, ou 12 Mbps com AV1). Clientes antigos, aparelhos incompatíveis ou conexões que acumulam atraso podem exigir uma codificação RTP separada. Na sala marcada pelo Cloudflare, o SFU recebe uma cópia e distribui aos espectadores.
- **Linux com NVIDIA e Wayland** usa o portal de compartilhamento, PipeWire, Python 3 com PyGObject e libportal, e GStreamer com o plugin de PipeWire e NVENC. Para conferir o suporte, use `gst-inspect-1.0 nvh264enc` e `gst-inspect-1.0 nvav1enc`. Se o encoder nativo não iniciar, o Resenha tenta a captura do Electron, que pode usar CPU. Se o jogo ficar pesado, experimente H.264 ou Auto e confira o encoder em **Ao vivo**.
- **Windows**: o áudio da tela sem a voz da call precisa do Windows 10 22H2 ou mais novo.
