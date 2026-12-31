# Como instalar o Resenha

Você vai precisar de duas coisas:

1. **O app**, no [site](https://lucaslomiento.github.io/resenha/#baixar) ou na página de [Releases](https://github.com/LucasLomiento/resenha/releases/latest): pra Windows, Linux e Android.
2. **Um convite**: o link que alguém de um servidor te manda, tipo `https://resenha.lucaslomiento.workers.dev/i/aB3x9Kq`. Com o app instalado, o link abre direto nele.

O servidor é automático: não precisa configurar nada.

Depois de instalado, o app do computador **se atualiza sozinho**. Quando sai versão nova, aparece um botão de download no pé da coluna de servidores, à esquerda (ou em Configurações → Aplicativo). No celular, o app avisa e abre o download no navegador (veja "Android", abaixo).

---

## Windows

1. Na página de [Releases](https://github.com/LucasLomiento/resenha/releases/latest), baixe o **`Resenha-Setup-….exe`** e abra.
2. Se aparecer **"O Windows protegeu o computador"**, clique em **Mais informações** e depois em **Executar assim mesmo**. O aviso aparece porque o app não tem assinatura digital paga, não porque tenha algo errado.
3. Siga o instalador. Ele cria atalho na área de trabalho e no menu Iniciar.
4. Se o **Firewall do Windows** perguntar, marque **Redes privadas** e clique em **Permitir acesso**. Sem isso, a conexão direta da call pode falhar.

Prefere não instalar? Tem também o **`.zip`**: é só extrair e abrir o `Resenha.exe`. Mas essa versão não se atualiza sozinha.

**Pra transmitir a tela com áudio sem mandar a voz da call junto, precisa de Windows 10 22H2 ou Windows 11.** Em Windows mais antigo funciona, mas o áudio da tela leva a voz de todo mundo junto. Pra ver sua versão, aperte `Win + R`, digite `winver` e dê Enter.

### Apareceu “Falha ao desinstalar os arquivos do aplicativo antigo” com o código 2?

1. Se o ícone do Resenha estiver perto do relógio, clique nele com o botão direito e escolha **Fechar o Resenha**. O X da janela pode só esconder o app.
2. Se o instalador oferecer **Repetir**, use esse botão. Se só houver **OK**, feche o aviso, baixe o **Resenha-Setup** na [última versão](https://github.com/LucasLomiento/resenha/releases/latest) e abra pela pasta Downloads.
3. Se o erro persistir, reinicie o Windows e execute o instalador antes de abrir o Resenha. Se o app abrir sozinho, feche pelo ícone ao lado do relógio.

Preserve a pasta `%APPDATA%\Resenha`. Se precisar entrar na call enquanto resolve a atualização, extraia o ZIP oficial em uma pasta nova e abra o `Resenha.exe` de lá.

### Microfone não funciona?

Vá em **Configurações → Privacidade e segurança → Microfone** e ligue **"Permitir que aplicativos da área de trabalho acessem o microfone"**.

---

## Linux

**Arch / CachyOS / Omarchy / Manjaro:** baixe o `Resenha-…-x64.pacman` e rode:

```bash
sudo pacman -U ~/Downloads/Resenha-*-x64.pacman
```

**Outras distros (Ubuntu, Fedora…):** baixe o `Resenha-…-x86_64.AppImage` e rode:

```bash
chmod +x ~/Downloads/Resenha-*.AppImage
~/Downloads/Resenha-*.AppImage
```

O áudio da tela no Linux precisa do **PipeWire**, que já é o padrão nas distros atuais.

Pra atualizar pelo app no pacote `.pacman`, ele pede a sua senha: numa janelinha do sistema (KDE) ou num terminal que abre sozinho.

---

## Android

1. No celular, abra o [site](https://lucaslomiento.github.io/resenha/#baixar) ou a página de [Releases](https://github.com/LucasLomiento/resenha/releases/latest) e baixe o **`Resenha-….apk`** (Android 7 ou mais novo).
2. Abra o arquivo baixado. O app não está na Play Store, então na primeira vez o Android pede pra liberar a instalação de apps de fora da loja (pelo navegador ou pelo gerenciador de arquivos): libere e volte.
3. Instale, abra e entre com a sua conta (ou crie a conta com o convite).
4. Quando ele pedir, deixe mandar **notificações**: é por elas que chegam as mensagens privadas, as ligações e as menções com o app fechado. Em Configurações → Notificações tem um **aviso de teste**.

O app do celular **não se atualiza sozinho**: quando sai versão nova, ele avisa e abre o download no navegador. É só instalar por cima: você continua logado.

Na call, com a tela apagada, fica uma notificação "Na call" com os botões **Mutar** e **Sair**. No celular não dá pra compartilhar a tela, rabiscar, pôr o Spotify na call (ouvir e controlar o de outra pessoa dá) nem escolher a saída do som.

---

## Primeiro acesso

1. Abra o link do convite (ele abre o app) ou abra o app e clique em **Criar conta**.
2. Escolha um **nome de usuário** (único, é com ele que você entra), um **nome de exibição** (como aparece pros outros) e uma senha de pelo menos 8 caracteres. Se o convite não veio preenchido, cole o código ou o link.
3. Pronto: você já entra no servidor do convite. Da próxima vez o app abre logado.

**Já usava antes da 1.0?** Nada muda: o app atualiza e continua logado, com todas as mensagens. Se precisar entrar de novo, vale o apelido antigo ou o nome de usuário novo (aparece embaixo do seu nome, no canto de baixo).

## Usando

- **Servidores:** a coluna da esquerda tem a casinha do **Início** (amigos e mensagens privadas) e os seus servidores. O **+** cria um servidor ou entra em outro com convite.
- **Convidar alguém:** clique no nome do servidor, no topo, e em **Convidar pessoas**. Dá pra escolher por quanto tempo o link vale e quantas pessoas podem usar.
- **Amigos e mensagens privadas:** ficam no **Início**. Pra falar com alguém, clique no nome da pessoa (no chat ou na lista de membros) e em **Mensagem**. Na conversa, os botões de telefone e câmera, no topo, fazem uma ligação.
- **Entrar na call:** clique no canal de voz (o com alto-falante). A call aparece no painel de baixo, à esquerda, e o telefone vermelho sai dela.
- **Mutar e ensurdecer:** botões de microfone e de fone, no painel de baixo.
- **Câmera e tela:** com a call aberta, use os botões de câmera e de tela no painel de baixo. Na tela, escolha a qualidade (até 1440p a 60 fps) e se quer mandar o áudio. Do outro lado aparece **AO VIVO**, e é só clicar pra assistir. Clicando de novo no botão da tela dá pra trocar a qualidade e o codec sem parar e ver quantas pessoas estão assistindo.
- **Spotify na call:** o botão de nota musical, no painel de baixo, põe o seu Spotify na call (precisa de Premium; no Linux e no Windows). No Linux, na primeira vez o painel instala o `librespot` (pede a senha); no Windows ele já vem junto. O painel mostra como criar o seu app do Spotify (uns 2 minutos, uma vez só: o Spotify só libera busca e controles pra apps cadastrados) e conecta a sua conta pelo navegador. Ele aparece como mais um na sala e toca pra todo mundo: qualquer um pula, pausa, busca música ou playlist e põe na fila, e cada um acerta o volume do bot clicando nele, dentro do canal de voz.
- **Ver todo mundo da call:** clique em **Na call**, no painel de baixo, ou no canal de voz: abre a tela da call, com um bloco por pessoa.
- **Volume de cada pessoa:** clique no nome dela dentro do canal de voz. Vai até 200% (o som é amplificado no Resenha, sem mexer no volume do sistema).
- **Mudar de sala sem querer:** em Configurações → Voz e vídeo → Call, ligue **Mudar de sala com clique duplo**: estando numa call, trocar de canal de voz pede dois cliques.
- **Assistindo:** dá pra voltar pro chat e a transmissão vira uma miniatura que se arrasta e redimensiona. Também tem a **janela flutuante**, que fica por cima de tudo, até de outros apps.
- **Mensagens:** passe o mouse numa mensagem pra reagir, responder, editar ou fixar; o **⋯** tem o resto. `@` menciona alguém e `#` um canal. Com o campo vazio, **↑** edita a sua última mensagem. A busca fica no topo do chat.
- **Imagens e arquivos:** clipe ao lado do campo, `Ctrl+V` com um print, ou arraste pro chat. Até 25 MB por arquivo.
- **Pular pra qualquer canal ou conversa:** `Ctrl+K`. `Alt+↑` e `Alt+↓` vão pro canal de cima e de baixo.
- **Status:** clique na sua foto, no painel de baixo: online, ausente, não perturbe, invisível ou um texto seu.
- **Configurações** (engrenagem no painel de baixo):
  - **Perfil:** foto, nome, "sobre mim" e cor.
  - **Aparelhos:** onde a sua conta está aberta; dá pra sair de um ou de todos.
  - **Senha:** trocar a senha (isso já desconecta os outros aparelhos).
  - **Voz e vídeo:** microfone, saída, redução de ruído, "só transmitir quando eu falar", câmera e codec da transmissão. A **redução de ruído** (RNNoise) tira teclado, ventilador e barulho de fundo.
  - **Notificações:** sons e avisos do sistema (dá pra esconder o texto da mensagem, bom quando a tela está sendo compartilhada).
  - **Atalhos:** teclas pra mutar, ensurdecer, compartilhar a tela, sair da call e mostrar o Resenha. O padrão é `Ctrl+Shift+M` pra mutar e `Ctrl+Shift+D` pra ensurdecer.
  - **Aplicativo:** abrir com o computador, bandeja, tamanho da interface (também com `Ctrl +`, `Ctrl −` e `Ctrl 0`) e atualizações.
  - **Privacidade:** quem pode te mandar mensagem privada, bloqueados, baixar uma cópia dos seus dados e excluir a conta.
- **No seu servidor** (ou se o seu cargo deixar): o menu no nome do servidor tem **Configurações do servidor**, com cargos, membros, convites, banimentos e o registro de tudo que a moderação fez. Os canais se organizam arrastando na lista, e a engrenagem de cada canal abre as configurações e as permissões dele.

## Problemas comuns

- **A call conecta, mas ninguém se ouve, ou o ping não aparece:** a rede de algum dos dois está bloqueando a conexão direta (o app avisa: "Não deu pra conectar direto com…"). Confira se o app foi liberado no Firewall do Windows (passo 4). Se continuar, peça pro dono do Resenha marcar a sala como "pelo Cloudflare" (a nuvem ao lado do nome): aí a call passa pelo Cloudflare e conecta mesmo com a rede bloqueando.
- **Transmissão travando:** clique no botão da tela, no painel de baixo, e baixe a qualidade pra 1080p ou 720p, ou troque o codec pra **H264**. Cada pessoa assistindo consome upload de quem transmite.
