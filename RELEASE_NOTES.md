## 1.21.0 — Mais fôlego pro jogo durante a transmissão

- **NVENC no Linux com Wayland.** Com uma placa NVIDIA e o suporte do GStreamer, o Resenha usa a placa pra codificar a tela desde o primeiro espectador em salas P2P. O modo Auto escolhe H.264. Também dá pra escolher AV1 se a placa tiver suporte. Todos os espectadores compatíveis recebem o mesmo vídeo, com uma só codificação.
- **A prévia pausa quando você volta pro jogo.** Quem assiste continua recebendo a transmissão. Ao voltar pro Resenha, a prévia reaparece.
- **Rabiscos só para quem assiste.** No Wayland, essa opção vem ligada e os desenhos aparecem sobre o vídeo de quem assiste. Se quiser vê-los no seu monitor, desligue **Só para quem assiste** no painel **Ao vivo**. A camada agora redesenha só as áreas afetadas, a cerca de 30 fps, e espera três segundos antes de se esconder.
- **Confira o encoder em Ao vivo.** O painel avisa quando identifica que a CPU está codificando. Se isso acontecer com AV1 durante o jogo, experimente H.264 ou Auto. Em 1440p, o limite de H.264 subiu de 12 para 18 Mbps por espectador.

**Atualizem o app de quem transmite e de quem assiste** pra todos verem os rabiscos no vídeo. No Linux, a opção de NVENC fica em **Configurações → Voz e vídeo → Avançado**. Se o encoder nativo não iniciar, o Resenha tenta a captura normal do Electron.

## Como atualizar

No computador, clique no botão de download no pé da coluna de servidores ou abra **Configurações → Aplicativo → Procurar atualização**. No celular, abra o aviso de atualização e instale o novo APK por cima do atual.
