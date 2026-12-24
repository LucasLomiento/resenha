# Design do Resenha

Guia da interface: o que o app parece, por quê, e como fazer tela nova sem destoar. Os tokens estão em `app/src/renderer/app.css`, os componentes em `app/src/renderer/ui/kit/` e os protótipos das telas que vão chegar em `app/src/renderer/ui/proto/`.

## Princípios

1. **Um lugar pra cada coisa.** Se um controle aparece em dois lugares, um deles sai. A câmera e a tela ficam só no dock; a qualidade da transmissão fica no diálogo e no painel ao vivo, não nas configurações.
2. **Nada muda de lugar.** O botão troca de ícone, de cor ou de texto, mas não de posição, em nenhum estado e em nenhum tamanho de janela. O e2e confere isso no dock.
3. **Texto só quando ajuda a decidir.** Rótulo curto, descrição de uma linha, e só se mudar a escolha de alguém. Jargão técnico (codec, RNNoise, bitrate) fica em "Avançado" ou some.
4. **Noite elétrica (1.13).** Superfícies em grafite neutro, quase preto, sem tinta de cor; um acento só, o azul elétrico, que é a cor da marca e do que é seu (botão principal, item aberto, seleção, sua reação, seu link). Nada de violeta (o app não pode lembrar o Discord) e nada de verde fora de "falando/online" (a primeira versão com lima foi recusada: tudo ficava meio verde).
5. **Calmo por padrão, vivo quando importa.** Grafite na maior parte do tempo; azul na ação principal e no que é seu, verde quando alguém fala, vermelho quando é ao vivo, menção ou perigo, amarelo pra ausente e aviso. Cor translúcida em área grande suja o grafite: em fundo de linha ou de painel, só cinza; o acento fica no fio, no ícone ou numa barra.
6. **Teclado e leitor de tela contam.** Todo botão de ícone tem nome; o status tem forma além da cor; o Esc fecha só a camada de cima.

## Identidade

- **Ícone:** balão rindo com headset azul, sobre squircle grafite com o brilho do acento (`app/build/icon.svg`; os tamanhos pequenos são desenhados à parte, na grade de pixels). Os PNG e o `.ico` saem do `app/build/render-icons.sh`.
- **Bandeja:** fora da call é o ícone; na call com o microfone aberto, vira um quadrado verde com o microfone branco, que clareia enquanto você fala (como a bolinha do Discord); mutado ou ensurdecido, um quadrado vermelho com o microfone ou o fone cortado (o tray do Omarchy desenha a 12 px, então nada de selo no canto: a cor do ícone inteiro é o aviso). No Linux a janela troca de ícone junto (verde na call e vermelho, sem piscar quando fala); no Windows o mesmo ícone vai como selo na barra de tarefas.
- **Degradê da marca:** `--brand-gradient` (#78c4ff → #4f8cff → #3d6bff). Usar pouco: borda do ícone de boas-vindas do canal, estado vazio.
- **Fundo da janela:** uma luz azul bem fraca no alto à esquerda (5%), que some atrás do painel.
- **Tipografia de marca:** **Bricolage Grotesque** (com tamanho óptico) nos títulos: nome do servidor, cabeçalho do painel, boas-vindas do canal, título de página, de modal e de seção, e o login. O resto da interface continua em Geist.
- **Forma:** botões e chips em pílula; 10–12 px em itens e campos, 16 px em cartões, 18 px no painel e no dock, 22 px em modais. Servidores em azulejos de raio fixo (14 px), sem a mudança de forma no hover.
- **Tela de entrada:** dividida. À esquerda, o mascote ao lado de "Resenha" grande, a frase "A call da sua turma." e a vitrine (`ui/login/Showcase.svelte`): quatro cartões soltos que contam o app em loop: a call com o anel verde passando de quem fala pra quem fala, o chat com as mensagens chegando depois do "digitando", uma transmissão AO VIVO com um rabisco se desenhando e o Spotify tocando. Os cartões flutuam e acompanham o mouse de leve (paralaxe); tudo para com `prefers-reduced-motion`. À direita, o formulário num cartão de vidro, com as abas **Entrar | Criar conta** no topo: o modo só muda pela pessoa (servidor vazio ou link de convite abrem em "Criar conta", uma vez). Em janela estreita (até 960 px) fica só o formulário, com o mascote e o nome no meio, em cima dele. A versão instalada fica no pé da janela (`ui/login/Version.svelte`); com versão nova, ela vem pra baixo do cartão com o que está acontecendo e o botão de atualizar (é o único aviso antes do login: quem reinstala de um instalador antigo pode não conseguir entrar).
- **Mascote** (`kit/Mascot.svelte`): o balão rindo de headset do ícone, desenhado em SVG, solto (sem o quadrado do ícone) e sempre com a cara do ícone (o XD; o dono não quis outras expressões). Flutua devagar e ri (pula, a boca mexe, saem ondinhas do microfone) quando pedem (`laughing`) ou com o mouse em cima de quem o contém. No login ri de 8 em 8 s e enquanto entra; no trilho é o botão do início, parado, e ri no hover. Em janela estreita, o login mostra o mascote e o nome no meio, em cima do cartão.

## Tokens

### Cor

| Token | Valor | Uso |
| --- | --- | --- |
| `--bg-canvas` | #09090b | Janela. Barra lateral e trilho ficam direto aqui. |
| `--bg-panel` | #111113 | Painel principal (chat, call, configurações por cima). |
| `--bg-raised` | #18181b | Cartões, dock, compositor, menus, modais. |
| `--bg-overlay` | #222226 | Item escolhido dentro de cartão. |
| `--bg-input` | #0c0c0e | Campos, segmentados, trilhos de medidor, blocos de código. |
| `--tint-rgb` | 255 255 255 | Base das camadas translúcidas (`rgb(var(--tint-rgb) / x)`). |
| `--hover` / `--selected` / `--press` | branco 4,5% / 8% / 11% | Estados por cima de qualquer superfície. |
| `--line` / `--line-strong` | branco 7% / 12% | Fios e bordas (sempre `box-shadow` de 1 px). |
| `--scrim` | quase preto 70% | Fundo de modal e do Ctrl+K (com desfoque). |
| `--glass` / `--glass-strong` / `--glass-fg` | grafite 74% / 88% · #f4f4f6 | Etiquetas e barras sobre vídeo e mapa; avisos. |
| `--fg` | #f4f4f5 | Texto principal. |
| `--fg-2` | #aaaab3 | Secundário (descrições, ícones). |
| `--fg-3` | #888892 | Apagado (rótulos, horários, placeholder). 5:1 nos cartões. |
| `--fg-4` | #52525b | Desligado. |
| `--accent` | #2b6cf5 | Preenchimento com texto branco (contraste 4,6:1): botão principal, interruptor ligado, seu play, contador do dock. |
| `--accent-rgb` | 79 140 255 | O azul elétrico (#4f8cff) pras versões translúcidas. |
| `--accent-fg` | #7aaaff | Acento como texto ou ícone sobre o escuro (links, sua reação, item aberto, ícone ligado). |
| `--accent-soft` / `--accent-line` | azul 14% / 45% | Fundo e borda de coisas "suas" pequenas (reação, menção no texto). |
| `--focus-ring` · `--selection` | fio de 1,5 px a 85% · 35% | Campo com foco; texto selecionado. |
| `--green` | #3dd68c | Falando, online, na call, atender. Só isso. |
| `--yellow` | #ffc44d | Ausente, aviso. |
| `--red` / `--red-fill` | #ff5a6b / #e23b50 | Ao vivo, menção, mutado, perigo. O `-fill` é o preenchimento com texto branco (contadores, AO VIVO, botão de perigo, recusar). |

Regras: nunca cor solta no componente (fora decoração de perfil e o verde do Spotify, só no bot); os neutros não puxam pra cor nenhuma; vermelho é sinal, não decoração; desligado é sempre cinza, nunca o acento apagado; azul é raro: a ação principal, o que é seu, o que está aberto.

### Tipografia

Fonte **Geist** (variável, empacotada com `@fontsource-variable/geist`) na interface, **Bricolage Grotesque** (`@fontsource-variable/bricolage-grotesque/opsz.css`, token `--font-display`) nos títulos e **Geist Mono** pra código, atalhos e convites. Nada vem de CDN (o CSP só aceita fonte do próprio app).

| Token | px | Uso |
| --- | --- | --- |
| `--text-3xl` | 32 | Boas-vindas do canal (Bricolage, 700, tracking -0,035em). |
| `--text-2xl` | 24 | Títulos grandes. A página das configurações usa 28 (Bricolage, 700); o login, 30. |
| `--text-xl` | 18 | Título de painel, nome no cartão de perfil. Cabeçalho do painel: Bricolage 17, 650; nome do servidor: 18, 700; modal: 20, 650. |
| `--text-lg` | 15 | Texto das mensagens e título do canal. |
| `--text-md` | 14 | Interface e rótulos (base do `body`). |
| `--text-sm` | 13 | Itens, descrições, botões. |
| `--text-xs` | 12 | Legendas, horários, rótulos de seção. |
| `--text-2xs` | 11 | Selos. |

Rótulos de seção em caixa normal (não em CAIXA ALTA), 12 px, peso 500, `--fg-3`. Números que mudam (ping, %, contadores) com `font-variant-numeric: tabular-nums`.

### Espaço, tamanho e forma

- **Grade de 4 px:** `--s-1` 4 · `--s-2` 8 · `--s-3` 12 · `--s-4` 16 · `--s-5` 20 · `--s-6` 24 · `--s-8` 32 · `--s-10` 40 · `--s-12` 48.
- **Alturas de controle:** `--h-sm` 28 · `--h-md` 34 · `--h-lg` 40 · `--h-xl` 44. Itens de navegação 34; linhas de configuração 56 no mínimo; cabeçalhos `--header-h` 56.
- **Raios:** `--r-xs` 4 · `--r-sm` 6 · `--r-md` 9 · `--r-lg` 12 · `--r-xl` 16 · `--r-2xl` 22 · `--r-panel` 18 · `--r-full` (botões, chips, abas, segmentados).
- **Sombras:** `--shadow-sm` (dock, painel), `--shadow-md` (dicas, barra de ações), `--shadow-lg` (menus, modais, miniatura). Sempre junto de um fio de 1 px (`0 0 0 1px var(--line-strong)`) e do `--highlight` (brilho de 1 px no topo).
- **Movimento:** `--t-fast` 100 ms (hover), `--t` 160 ms (troca de estado), `--t-slow` 260 ms (entrada de modal/tela). Curva `--ease`. Entradas com `rs-pop-in` (sobe 6 px e aparece). Tudo respeita `prefers-reduced-motion`.
- **Camadas:** miniatura 30 · configurações 35 · popover 40 · modal 50 · visualizador de imagem 70 · avisos 90 · dicas 100. As configurações (tela cheia) ficam abaixo de menus e modais, porque eles abrem de dentro delas.

## Layout

```
┌──────┬────────────┬──────────────────────────────────────────┐
│trilho│ barra      │ painel (solto, 8 px de margem, raio 14)   │
│ 72   │ lateral    │ ┌ cabeçalho 52 ──────────────────────────┐│
│      │ 248        │ │                               │ membros ││
│      │ (no fundo  │ │ mensagens                     │ 248     ││
│      │ da janela) │ │                               │         ││
│┌ dock (trilho + barra) ┐│ │ compositor                │         ││
│└───────────────────────┘│ └───────────────────────────┴─────────┘│
└─────────────────────────┴──────────────────────────────────────┘
```

- **Barra lateral e trilho direto no fundo** da janela; só o conteúdo é um painel. Menos caixas, cara de app novo.
- O cabeçalho da barra lateral e o do painel têm a mesma altura (52) e o mesmo centro (y = 34), e o dock termina na mesma linha do painel (8 px da borda).
- **Dock** (rodapé do trilho e da barra lateral, de ponta a ponta): um cartão só com a call em cima (status, sinal, sair; Câmera e Tela) e você embaixo (avatar com status, nome, mutar, ensurdecer, configurações). A call aparece por cima sem mexer na sua linha. Mutar e ensurdecer têm uma setinha colada (e o botão direito) com o menu do aparelho de entrada/saída e o perfil do microfone (Isolar voz, Estúdio, Personalizado). Falando, a sua foto ganha o anel verde, por cima da moldura quando tem.
- **Janela mínima (940 × 560):** tudo cabe. Nos protótipos, abaixo de ~780 px de painel a lista de membros e o tópico do canal saem (container query) e a coluna "Agora" do início some.
- **Tela da call:** blocos 16:9 que crescem até ocupar a área toda (pela largura ou pela altura), sempre centralizados; foto de cada um quando não tem câmera.
- **Configurações em tela cheia, com a cara do app:** navegação direto no fundo à esquerda (232–292 px, cresce com a janela) e a página num painel solto que ocupa o resto da janela (igual ao painel principal, 8 px do fundo), com o conteúdo no meio numa largura boa de ler (até 880 px; a do perfil, com o formulário e a prévia lado a lado, até 1160). A rolagem é do painel (a barra fica na borda dele) e o fechar fica parado no canto (dica "Fechar · Esc"). A navegação e o título nunca mudam de lugar entre páginas (o e2e confere).
- **Onde fica cada opção:** Voz e vídeo = Áudio (microfone, saída, teste), Processamento da voz (redução de ruído, limiar, eco, ganho), Câmera, Conexão (melhor caminho), Transmissão (rabiscos) e Avançado (codec e estatísticas da transmissão). Aplicativo = Idioma e aparência (idioma, tamanho da interface), Comportamento (mudar de sala com clique duplo), Ao ligar o computador, Janela, Atualizações. Regra: a opção mora onde a pessoa procuraria pelo efeito dela, não pelo assunto técnico (o clique duplo mexe na navegação, não no áudio).

## Componentes (`ui/kit`)

Tudo exportado por `ui/kit/index.ts`. Nenhum componente do kit importa o store: servem pro app e pros protótipos.

| Componente | Pra quê | Detalhes |
| --- | --- | --- |
| `Button` | Ações com texto. | `variant`: primary (uma por tela), secondary, ghost, danger-soft (sair, apagar no meio da página), danger (só na confirmação). `size` sm/md/lg, `icon`, `loading`, `full`. |
| `IconButton` | Ações só com ícone. | `label` é obrigatório (vira nome acessível e dica). `size` 28/32/36/40, `variant` ghost/subtle/glass (sobre vídeo), `tone` + `active` pros estados ligados (mutado = danger, câmera = accent). |
| `Icon` | O único jeito de pôr ícone. | Nomes do Resenha (`mic`, `screen`, `phone-off`…), mapeados pro Lucide. Traço fixo de 1,75 px em qualquer tamanho. |
| `tooltip` (ação) | Dica no lugar do `title` nativo. | `use:tooltip={'Texto'}` ou `{ text, placement, shortcut }`. Aparece em 420 ms; as seguintes, na hora. |
| `TextField` | Campo de texto. | Rótulo em cima, `hint` de uma linha, `error` com ícone, `icon` na esquerda, `mono` pra códigos. Senha ganha sozinha o olho (mostrar) e o aviso do Caps Lock. |
| `Select` | Lista curta de opções do sistema (dispositivos). | Nativo, estilizado; seta própria. |
| `Switch` | Liga/desliga que vale na hora. | É um checkbox com `role="switch"`: rótulo clicável e teclado funcionam. |
| `Segmented` | 2–4 opções exclusivas, curtas. | Marcador desliza. Com `hint`, vira duas linhas (ex.: Fluidez / Jogos e vídeos). |
| `RadioGroup` | Opções exclusivas que pedem uma frase cada. | Dentro de um cartão (`Section`). |
| `Tabs` | Filtros de uma lista (Amigos: Online, Todos, Pendentes). | Pílulas; `count` e `alert` (contador vermelho). |
| `Slider` | Volume. | Trilho preenchido com o acento. |
| `Meter` | Nível do microfone. | Com `threshold`, a própria barra vira o controle do limiar (marca branca arrastável). |
| `Avatar` | Pessoa ou servidor. | Foto ou degradê com iniciais (sem "de/da/do"), `status`, `speaking` (anel verde), `square` (servidor), `cutout` = cor do fundo atrás. `decoration` (moldura do perfil), `animated` (a foto animada) e `play` (anima os dois: no cartão sempre, nas listas só no hover). |
| `ColorPicker` | Cor livre (tema do perfil). | Quadro de saturação/brilho, matiz e código; avisa a cada movimento, pra prévia acompanhar. Vai dentro de um `Popover`. |
| `StatusDot` | Status. | Forma além da cor: bolinha (online), lua (ausente), menos (não perturbe), anel (offline). |
| `Badge` | Selos. | neutral/accent/success/warning/danger, `count` (menções), `live` (AO VIVO com pulso), `dot` (cor de cargo). |
| `Kbd` | Atalhos. | "Ctrl + Shift + M" vira três teclas. |
| `SignalBars` | Qualidade da conexão. | Três barras com a cor do ping; o número fica na dica. |
| `NavItem` | Item de navegação (canal, conversa, página). | `active`, `unread` (texto forte + ponto azul no vão à esquerda), `muted`, `count`, `leading`/`trailing`. |
| `Section` + `Row` | Configurações. | Cartão com linhas separadas por fio. `Row`: rótulo + descrição à esquerda, controle à direita; `stack` (controle embaixo, largura toda), `indent` (depende da de cima), `disabled`. |
| `PageHeader` | Título de página. | Com ações à direita. |
| `SettingsLayout` | Configurações em tela cheia. | Navegação com títulos, separadores e item de perigo (Sair). |
| `Modal` | Diálogo. | sm/md/lg/xl (400–760), título, descrição opcional, rodapé à direita. Esc e clique fora fecham. Foco entra e volta. |
| `Popover` | Painel flutuante ancorado. | Encosta no alvo, vira se não couber, fecha com clique fora e Esc. `inline` pra protótipo. |
| `Menu` | Menu de contexto e de opções. | Itens com ícone, `hint` (atalho/valor), `checked`, `danger`, separador e título de grupo. Setas, Home, End e Enter (aberto pelo mouse, nada aparece marcado até a primeira seta). Mais alto que a janela, rola. |
| `EmptyState` | Lista vazia. | Ícone em azulejo com borda da marca, título, uma frase, ação opcional. |
| `Spinner` | Carregando. | Só onde a espera passa de ~300 ms. |

**Camadas e Esc:** modal, menu, popover, configurações e visualizador de imagem entram numa pilha (`kit/layers.ts`). O Esc fecha só a de cima. Campo que usa o Esc pra si (editar mensagem, renomear canal) marca `data-own-escape`.

## Sons

Sintetizados na hora (`lib/sounds.ts`), um timbre por família, pra dar pra saber o que aconteceu sem olhar:

| Família | Timbre | Sons |
|---|---|---|
| Você na call | marimba, arpejo de 4 notas (sobe ao entrar, desce ao sair) | `self-join`, `self-leave` |
| Os outros na call | gota (sobe/desce) | `join`, `leave` |
| Microfone | clique com glissando (o agudo é desmutar: o ouvido guarda a nota do ataque, então ele começa em cima) | `mute`, `unmute` |
| Fone | clique grave duplo (o mais agudo é voltar a ouvir) | `deafen`, `undeafen` |
| Transmissão | brilho (sinos em arpejo) | `live`, `stream-end` |
| Quem assiste a sua tela | sopro + sininho | `viewer-join`, `viewer-leave` |
| Conversa | sino de vidro (menção: duas notas, mais brilhante) | `message`, `mention` |
| Ligação | frase de sinos (tocando) e o "tuuu" de 425 Hz (chamando) | `ring`, `ringback` |
| O dono do Resenha entra | fanfarra: marimba subindo e acorde de sinos com brilho (no lugar de `join`, e de `self-join` pra ele) | `founder-join` |
| O Pioneiro entra | chamado de explorador: sopro que sobe e sinos em quartas e quintas (idem) | `pioneer-join` |

Tudo passa por um reverb curto e um compressor. O volume de cada som foi medido (RMS em janelas de 50 ms, renderizando offline) e acertado na tabela `LEVEL`: avisos de atenção (ligação, menção) um pouco acima, cliques frequentes um pouco abaixo. Som novo: meça antes de pôr.

## Ícones

- Um conjunto só: **Lucide** (`@lucide/svelte`), sempre pelo `Icon` do kit.
- Traço de 1,75 px absoluto (não engrossa nem afina com o tamanho).
- Tamanhos: 14 (dentro de texto e selos), 16 (botões pequenos, menus), 18 (padrão), 20 (cabeçalhos, botões grandes), 24 (estados vazios).
- O ícone mostra a coisa, não o estado ao contrário: o botão de câmera desligada usa o ícone da câmera (sem risco); o estado ligado é a cor. Risco só onde ele é o estado (microfone mutado, fone ensurdecido).

## Textos

**Tom:** amigo que manja, falando direto. Português do Brasil, frases curtas, sem ponto de exclamação, sem "por favor", sem "você deseja…?".

- **Rótulos:** substantivo ou verbo curto, em caixa normal. "Microfone", "Saída", "Câmera". "Só transmitir quando eu falar".
- **Botões:** verbo no infinitivo dizendo o que acontece. "Compartilhar", "Gerar convite", "Sair", "Apagar". O botão de confirmar repete o verbo do título ("Apagar mensagem?" → Apagar).
- **Descrições:** uma linha, só se mudar a decisão. "Útil pra quem usa caixa de som." Nada de explicar o óbvio ("Clique aqui para…").
- **Erros:** o que aconteceu + o que fazer, sem culpar. "A mensagem não foi enviada. Tente de novo." "Sem acesso ao microfone." Erro de campo embaixo do campo, em vermelho, com ícone.
- **Avisos (toasts):** uma frase. Erro some em 6 s, informação em 4,5 s.
- **Estados vazios:** título que diz o que é + uma frase do que fazer. "Nada fixado ainda" / "Fixe mensagens importantes pra achar depois."
- **Números:** "1 pessoa", "3 pessoas" (plural certo sempre); horas "14:32"; datas "Hoje", "Ontem", "sexta, 3 de outubro".
- **Coloquial, mas escrito:** "pra" e "tá" podem; gíria que trava leitura, não.

**Vocabulário fixo** (usar sempre o mesmo termo):

| Use | Não use |
| --- | --- |
| call, Na call, Sair da call | chamada de voz, voz conectada |
| Compartilhar tela · Ao vivo · Parar | transmitir (no botão), stream, live |
| Mutar / Desmutar · Ensurdecer / Voltar a ouvir | silenciar o microfone |
| Mensagem privada · Mensagens privadas | DM, mensagem direta |
| Servidor (o grupo, na arquitetura nova) | guild, comunidade |
| Canal · Categoria · Cargo · Convite | sala, role |
| Configurações | preferências, opções |
| Sair da conta | deslogar, logout |
| Apelido (hoje) → Nome de exibição e Nome de usuário (contas novas) | nick, handle |

## Telas de hoje (o que mudou)

| Tela | Antes | Agora |
| --- | --- | --- |
| Entrar / criar conta | Cartão com rótulos em caixa alta e link "Tenho um convite…". | Cartão com o brilho da marca, título que diz o que a tela faz ("Entrar no Resenha" / "Criar conta"), campos grandes, erro em caixa vermelha, troca de modo embaixo do cartão. |
| Barra lateral | Três rótulos em caixa alta, dois "+" iguais, bolinha de conexão no topo. | "Canais", "Voz", "Mensagens privadas"; um menu no nome do grupo (admin) com Convidar e Configurações; conexão só aparece quando cai (pílula "Conectando…" no painel). Ping virou barras de sinal com o número na dica. |
| Voz | Painel de voz + barra do usuário separados; câmera repetida na tela da call. | Um dock só, botões sempre no mesmo lugar; a tela da call mostra só os blocos. |
| Chat | "Hoje às 14:32" ao lado do nome + divisória com a data (data duas vezes). | Hora ao lado do nome, data só na divisória ("Hoje", "Ontem"); confirmação antes de apagar (Shift + clique apaga direto); prévia de anexos em miniaturas com progresso. |
| Compartilhar tela | Qualidade com "(QHD)", "Prioridade" com parênteses, texto longo do áudio. | Qualidade e "Priorizar" com uma linha de dica cada; "Compartilhar o som" com uma frase por sistema; apps como chips. |
| Painel ao vivo | Qualidade, prioridade e codec; contagem também no painel de voz. | Qualidade e priorizar; contagem só aqui; Ver minha tela e Parar. O codec foi pra Avançado. |
| Player | Botões com `title` nativo. | Barra de vidro com dicas próprias, mesma ordem sempre; nome de quem transmite com selo AO VIVO. |
| Configurações | Modal 680 × 680 com seis abas e muito texto. | Tela cheia: Minha conta, Voz e vídeo, Notificações, Atalhos, Aplicativo, Grupo, Sair da conta. "Comprimir imagens" saiu (sempre comprime); codec, estatísticas, eco e ganho em "Avançado"; "RNNoise/Do Chromium/Desligada" virou "Forte/Leve/Desligada"; versão aparece uma vez só (Aplicativo). |
| Avisos | Fundo vermelho ou azul chapado. | Cartão escuro com ícone colorido. |

### Mapa do servidor

- **Entrada:** "Mapa" no topo da lista de canais, com os rostinhos (18 px) de quem está nele agora. Abre no painel, no lugar do chat (`client.openMap()`); qualquer canal volta pro chat.
- **Cabeçalho** igual ao do chat: ícone, "Mapa", quem está lá (some em painel estreito) · Buscar lugar (Enter), Marcar lugar, Marcadores, Estilo do mapa, "Google Maps ↗" (vira só o ícone em painel estreito).
- **No mapa:** pílula no topo pra "Fulano está movendo o mapa" e "Clique no mapa pra marcar"; cursores dos outros com a cor da pessoa e o nome; zoom e "voltar pro norte" num grupo de vidro à direita; créditos do mapa (compactos, mas sempre lá: a licença pede).
- **Marcador:** gota na cor escolhida (as seis cores das pessoas), nome aparece no hover. Clicar abre o cartão (quem marcou, quando, Google Maps, Apagar). Botão direito no mapa também marca.
- **Escuro** do OpenFreeMap puxado pro tom do painel; "Claro" e "Colorido" pra quem quiser (cada um escolhe o seu).

### Lista de canais com largura ajustável

- A borda direita da lista de canais (o vão até o painel) é uma alça: o cursor vira de redimensionar e aparece uma linha azul fina. Arrastar alarga ou estreita (216 a 420 px); duplo clique volta aos 248 px; com o foco nela, as setas mudam de 16 em 16 (Shift: 48). A largura fica guardada. Numa janela estreita a lista cede pro chat continuar cabendo.

### Importar do Discord

- **Entradas:** "Importar canais do Discord" no menu do servidor (pra quem gerencia canais) e "Trazer do Discord" no "+" do trilho (cria um servidor novo).
- **Passo 1:** área grande pra colar (Ctrl+V), arrastar ou escolher o print, com três dicas curtas (print só da lista de canais; abrir categorias fechadas; nada é criado antes de conferir).
- **Passo 2:** o print com uma faixa de luz azul passando, e "Lendo os canais do print… leva uns 10 segundos".
- **Passo 3 (conferir):** o print à esquerda e a lista à direita, editável: o ícone (# ou alto-falante) troca o tipo, o nome é um campo direto, o X tira. Categoria em caixa normal (o Discord mostra em CAIXA ALTA). Interruptor "Manter os emojis". Resumo no topo ("2 categorias, 3 canais de texto e 2 canais de voz"). No servidor novo, o nome vem do print (sem o ✨ do fim).

### Busca nas configurações

- **Campo no topo da navegação** das configurações (Ctrl+F foca). Com texto, a navegação vira a lista de resultados: ícone da página, nome da opção e "Página · Seção" embaixo. Setas escolhem, Enter abre, Esc limpa (com o campo vazio, fecha as configurações).
- **Abrir um resultado** vai pra página, rola até a opção e faz ela piscar de leve (fundo e contorno na cor de destaque, 2 s). Se ela estiver num grupo fechado ("Avançado"), o grupo abre.
- **Também no Ctrl+K**, no grupo "Configurações", depois de canais, pessoas e servidores ("configurações" abre a tela).
- **O que acha:** o nome, sem acento e com erro de uma ou duas letras, e as palavras-chave de cada opção (`lib/settings-search.ts`): sinônimos, o nome no Discord, em inglês. Opção nova entra no índice com `setting="<id>"` na linha; o teste `test:ui` confere que toda âncora existe.

### Aviso de atualização

- **Cartão no canto de baixo à direita**, acima do campo de mensagem (a ligação chegando tem a vez): ícone de download, "Resenha 1.2.2 chegou", uma linha do que fazer e "Novidades ↗" (a página da versão no GitHub) com o botão principal à direita. O X ("Depois") esconde até a próxima versão; o botão no pé do trilho continua lá.
- **Estados:** pronta ("Reinicie pra usar a versão nova", ou "Reiniciar agora tira você da call"), esperando a call acabar pra baixar ("Baixar agora"), baixando (porcentagem) e instalando ("Se pedir senha, é pra isso").
- **Fora do app:** um aviso do sistema por versão, quando ela fica pronta e a janela está fora de foco.
- **Depois de atualizar no meio de uma call:** uma pílula de vidro no alto do painel: ícone, "Você estava em **Geral** · Turma antes de atualizar.", **Reconectar** e o X ("Agora não"). Some ao reconectar, ao dispensar ou ao entrar em outra call. Ligação privada só aparece se a outra pessoa continua nela.

### Painel do Spotify

- **Tocando:** diálogo largo (até 940 px) em duas colunas. À esquerda o player: capa grande (a própria capa borrada vira a luz atrás), título na fonte de título (até duas linhas), artista com as tags de estilo, álbum, progresso, controles (o play redondo no verde do Spotify) e o volume no pé. À direita: as abas (Buscar, Fila, Playlists) e a busca paradas em cima, e só a lista rola (antes a busca grudava em cima da lista e as músicas passavam por baixo dela; o e2e confere que não).
- **Pôr o Spotify na call:** os três passos numerados (librespot, app do Spotify, conta), o número fica verde quando o passo está feito; o passo a passo do app aparece num cartão recuado embaixo do passo 2.

### Rabiscos na transmissão

- **Quem assiste:** lápis na barra do player quando quem compartilha deixa. Desligado por quem compartilha (ou compartilhando uma janela), o lápis fica apagado e a dica diz por quê ("Lucas não deixou rabiscar"); clicar repete num aviso. Rabiscando, aparece no topo uma pílula de vidro: "Rabiscando na tela de Fulano", Laser | Caneta e fechar (Esc também sai). O cursor vira mira. O próprio traço é desenhado aqui por cima do vídeo, igual ao de lá, cobrindo a cópia que volta atrasada pela transmissão (sem ver dobrado). O clique rápido aparece só pelo vídeo.
- **No monitor de quem compartilha:** traço na cor da pessoa com contorno escuro fino (aparece em fundo claro e escuro), etiqueta com o nome parada no começo do traço enquanto desenha (parada pra quem desenha conseguir cobrir a cópia). Laser some em 0,7 s; caneta fica 6 s e esmaece. Clique rápido vira um anel que abre, com o nome. Tudo escala com a altura do monitor (base 1080p).
- **Achar o monitor:** com dois monitores do mesmo formato, um quadradinho rosa (48 px) pisca no canto de cima à esquerda por um instante ao começar a transmitir. É o jeito de saber qual monitor está na captura.
- **Permitir:** interruptor "Deixar quem assiste rabiscar" no diálogo de compartilhar (antes de começar), "Rabiscos de quem assiste" no painel "Ao vivo" (durante) e "Quem assiste pode rabiscar na minha tela" em Voz e vídeo → Transmissão. É a mesma opção nos três.
- **Painel da transmissão:** "Rabiscos de quem assiste" com interruptor; "Limpar rabiscos"; e uma linha cinza explicando quando não dá (janela em vez de monitor, sistema sem layer-shell, monitor transmitido não encontrado). Não tem escolha de monitor: os rabiscos vão sempre pro monitor que está sendo transmitido.

### Código colorido

- **Bloco de código com linguagem** (` ```ts `): as cores saem dos tokens `--code-*` do `app.css` (palavra-chave no azul do acento, texto entre aspas verde, número amarelo, função ciano, tipo rosa, comentário cinza em itálico), sobre o `--bg-input`. Sem linguagem, ou com uma que o app não conhece, fica sem cor (sem adivinhar).
- **Copiar:** botão redondo no canto de cima à direita do bloco, só com o mouse em cima (no celular fica sempre lá, mais apagado); vira um ✓ verde por um instante.

### Enquete

- **Criar:** botão de barras ao lado do clipe, no campo de mensagem (some no celular enquanto a pessoa digita). O diálogo "Nova enquete": a pergunta, as opções uma embaixo da outra (Enter pula pra próxima e cria mais uma na última; X tira, com duas no mínimo), "Adicionar opção", o interruptor "Várias respostas" e a duração (24 horas por padrão).
- **Na conversa** (`ui/chat/PollCard.svelte`): um cartão de até 460 px no lugar do texto da mensagem. Em cima, "Enquete" pequeno no azul, a pergunta na fonte de título e a dica ("Escolha uma", "Escolha quantas quiser" ou "Encerrada"). Cada opção é uma linha clicável com a marca (bolinha no voto único, quadradinho em várias), o texto, e "votos · porcentagem" à direita; a barra do resultado cresce por trás do texto. A sua fica com fio e barra azuis; encerrada, a mais votada fica verde. A dica de cada opção mostra quem votou. No pé: total de votos, "Fecha em 3 horas" e, pra quem criou ou modera, "Encerrar enquete" (pede confirmação).

### Ordem dos servidores no trilho

- Arrastar o azulejo de um servidor pra cima ou pra baixo: ele fica apagado enquanto anda e um traço azul mostra onde vai cair (antes ou depois do servidor embaixo do mouse). A ordem vale só neste aparelho (`settings.guildOrder`); servidor novo entra no fim.

### Apertar pra falar

- **Onde:** Configurações → Atalhos, numa seção própria em cima dos outros atalhos: "Tecla de falar", com a frase do que muda ("o microfone só abre enquanto você segura ela…") e o mesmo campo de gravar tecla dos atalhos. O X tira a tecla, e aí o microfone volta a ficar aberto o tempo todo: não tem interruptor à parte.
- **Avisos:** embaixo da linha, em amarelo, quando o sistema recusou a tecla (o microfone fica fechado até escolher outra) ou quando a tecla precisa de modificador (fora do Hyprland). Ao entrar numa call com a tecla valendo, um aviso lembra de segurar.
- A seção só existe onde funciona (Hyprland e o resto do Wayland).

### Mensagem de voz

- **Gravar:** microfone no campo de mensagem (ao lado do emoji). Gravando, a linha vira: descartar (lixeira, ou Esc), ponto vermelho pulsando, o tempo, barrinhas do volume andando da direita pra esquerda e enviar (avião, ou Enter). Depois de parar: "Preparando o áudio…" (virando MP3) e "Enviando N%". Até 15 minutos; no limite, envia sozinho. Responde a mensagem que estiver marcada.
- **No chat** (`ui/chat/VoicePlayer.svelte`, também pra qualquer anexo de áudio): play/pausa redondo na cor de destaque, a onda (barras cinza que ficam azuis conforme toca; clicar ou setas pulam), o tempo (total parado, corrido tocando), velocidade 1× / 1,5× / 2× e baixar (o .mp3). Arquivo de áudio que não é mensagem de voz mostra o nome em cima da onda. Um toca por vez, pela saída de som escolhida.
- **Nos resumos** (aviso do sistema, busca, fixadas): "🎤 Mensagem de voz".

### Sala pelo Cloudflare

- **Na lista de canais:** nuvem na cor de destaque à direita do nome da sala de voz, com a dica "Pelo Cloudflare: voz, câmera e tela passam pelos servidores dele, não direto entre os PCs".
- **Ligar e desligar:** só o dono do Resenha, no menu de contexto da sala: "Passar pelo Cloudflare" (marcável). Pra mais ninguém o item existe.
- **Na call:** um aviso quando muda ("A sala agora passa pelo Cloudflare." / "A sala voltou a ir direto (P2P).") e, sem o TURN disponível, "Essa sala passa pelo Cloudflare, mas ele não está disponível agora: a call vai direto (P2P)." O ping de cada um mostra "relay" como rota.

## Telas que vão chegar (protótipos)

Cada uma tem um protótipo estático com dados de exemplo em `ui/proto`. Os nomes de campo dos exemplos (`proto/data.ts`) seguem o protocolo novo (`shared/protocol.ts` da 0.6+), então ligar nos dados é trocar `data.ts` pelo store.

**Como ver:** `VITE_PROTO=1 npm run dev:app` (abre direto nos protótipos), ou `#proto` / `#proto/<tela>` no endereço (num app aberto: F12 e `location.hash = '#proto'`). Funciona até num navegador comum pelo servidor do Vite, porque o modo protótipo não liga no servidor. Alt + ← / → passa de tela; o seletor fica embaixo. `/clean` no fim esconde o seletor.

**Capturas:** `npm -w app run proto:shots -- <pasta>` (com `PROTO_SMALL=1`, também na janela mínima). As do app de hoje saem do e2e com `RESENHA_SHOTS=<pasta>`.

### Trilho de servidores — `#proto/server`
- 72 px, direto no fundo. Início (logo do app) no topo, fio, servidores (azulejos de 44 com raio fixo de 14), "+" tracejado no fim (criar ou entrar), que fica azul no hover.
- Sem a marquinha do Discord: o aberto ganha um anel azul em volta (um `outline` afastado 2 px, com o vão transparente), o hover um anel cinza, e novidade é um ponto azul no canto de cima. Os fechados ficam um pouco apagados até o mouse passar. Menções num contador vermelho no canto de baixo.
- O cabeçalho da barra do servidor mostra o ícone dele (26 px) ao lado do nome, como um "espaço de trabalho".
- Servidor sem ícone: degradê do id com as iniciais (sem "de/da/do").
- **Precisa de dado:** `GuildInfo.icon` (imagem), não lidas e menções por servidor (somar `ReadState` dos canais).

### Barra do servidor — `#proto/server`, `#proto/server-menu`
- Cabeçalho com o nome e seta; abre o menu do servidor: Convidar pessoas, Configurações do servidor, Criar canal, Criar categoria · Notificações (valor atual à direita), Silenciar · Sair do servidor (vermelho). Itens que a pessoa não pode usar não aparecem.
- Categorias em caixa normal com seta (recolhe) e "+" no hover (criar canal, se puder).
- Canal: `#` (privado: cadeado), não lido = negrito + ponto azul, menções = contador, silenciado = apagado.
- Canal de voz com quem está dentro: avatar 22 (anel verde falando), câmera, mutado/ensurdecido em vermelho, AO VIVO (clica pra assistir).
- Dock igual ao de hoje; o subtítulo da call diz "canal · servidor".
- **Precisa de dado:** `Channel.parentId`, `overwrites` (privado), `ReadState`, `NotifySettings`.

### Chat completo — `#proto/server`, `#proto/server-reply`
- Cabeçalho: `#` + nome + tópico (some se faltar espaço) · Fixadas, Membros (ligado), Buscar.
- **Resposta:** linha acima da mensagem com avatar 16, nome e começo do texto, ligada ao avatar por uma curva. No compositor, barra "Respondendo a Fulano" com ×.
- **Menção:** pílula azul (`@Fulano`, `#canal`, `@everyone`). Se me menciona, a linha inteira ganha fundo cinza bem fraco e uma barra azul reta na borda esquerda.
- **Reações:** pílulas com emoji e número; a sua em azul; "+" aparece no hover.
- **Prévia de link:** cartão com barra da cor do site, nome do site, título (link), descrição e imagem 16:9.
- **Fixada:** alfinete pequeno ao lado da hora.
- **Barra de ações no hover:** Reagir, Responder, Fixar, Mais.
- **Sugestão de @menção:** lista acima do compositor (Pessoas, Cargos, @everyone com "Notifica todo mundo"), setas e Tab.
- Conversa privada não tem cor de cargo nos nomes.
- **Precisa de dado:** `Message.replyTo`, `reactions` (com `userIds` pra saber se é minha), `mentions`/`mentionRoles`/`mentionEveryone` (o "me menciona" sai daqui), `pinned`, `embeds`; **cor do site no embed** (opcional, sem ela a barra fica cinza); **largura e altura dos anexos de imagem/vídeo** (pra reservar o espaço e a rolagem não pular).

### Lista de membros — `#proto/server`
- 248 px dentro do painel, com fio à esquerda. Grupos: cargos separados (hoist) do mais alto pro mais baixo, depois "Online", depois "Offline" (apagado); cada um com "— N".
- Linha 44: avatar 32 com status, nome na cor do cargo, coroa amarela pro dono, embaixo o status personalizado ou "Na call · canal".
- Some quando o painel fica estreito (abaixo de ~780 px).
- **Precisa de dado:** `Role.hoist`, `Role.color`, `Member.roles`/`nick`, `Presence` (status + texto), dono (`GuildInfo.ownerId`).

### Cartão de perfil — `#proto/profile`
- 320 px, abre ao clicar em nome ou avatar (em qualquer lugar). Faixa com a cor do perfil, avatar 80 sobreposto com status, nome, nome de usuário (e o nome original, se tiver apelido), status personalizado em balão, Sobre mim, Membro desde, Cargos (com + pra quem pode dar cargo), Mensagem e Ligar.
- Na conversa privada vira o painel da direita, sem os botões, com "No Resenha desde" e "Servidores em comum".
- **Precisa de dado:** `User.accent`, `bio`, `avatar`, `Member.joinedAt`; **`createdAt` no User público** (hoje só no `Me`) e **lista de servidores em comum** (ou tirar essas linhas).

### Fixadas — `#proto/pins`
- Popover de 380 abaixo do alfinete: título com contador, cartões com autor, hora, texto, anexo; "Ir" e desafixar.
- **Precisa de dado:** `chat.pins`.

### Busca — `#proto/search`
- O campo do cabeçalho cresce quando tem texto; os resultados tomam o lugar da lista de membros: contador, Recentes/Relevantes, cartões por canal com o termo marcado em amarelo. Clicar leva à mensagem (`chat.history` com `around`).
- **Precisa de dado:** `chat.search` (total e mensagens).

### Ctrl+K — `#proto/switcher`
- Caixa de 580 no topo, sobre fundo escurecido. Resultados por grupo (Canais, Pessoas, Servidores) com as letras que bateram em azul; o primeiro já vem escolhido (Enter). Dica: `@` pessoas, `#` canais.
- **Precisa de dado:** nada novo (canais, pessoas e servidores que o app já tem).

### Menus de contexto — `#proto/menus`
- Mensagem: Reagir, Responder, Fixar, Copiar texto, Copiar link · Apagar.
- Membro: Perfil, Mensagem, Cargos · (Na call) Mutar pra todos, Mover pra…, Desconectar · Castigar…, Expulsar, Banir (vermelho). Só aparece o que a pessoa tem permissão pra fazer.
- **Precisa de dado:** permissões efetivas (`ready.permissions`).

### Status — `#proto/status`
- Abre no seu avatar do dock: status personalizado (balão + lápis), Online, Ausente (fica assim sozinho depois de 10 min sem mexer no computador; no Wayland, que não conta isso pros apps, sem mexer no Resenha nem falar na call), Não perturbe (sem notificações), Invisível (aparece offline), Editar perfil.
- **Precisa de dado:** `presence` (status + texto).

### Início: amigos — `#proto/home`, `#proto/home-pending`, `#proto/home-add`
- Barra: "Encontrar conversa" (abre o Ctrl+K), Amigos (com pedidos pendentes), Mensagens privadas com "+", conversas com avatar, nome, status ou prévia da última mensagem e contador.
- Página: abas Online, Todos, Pendentes; botão Adicionar amigo. Linhas com status; Mensagem e Mais. Pendentes: Recebidos (aceitar/recusar) e Enviados (cancelar). Adicionar: campo do nome de usuário, confirmação em verde, seu nome de usuário pra copiar.
- Coluna "Agora" (some em janela pequena): calls com amigos dentro, quem está ao vivo, Entrar.
- **Precisa de dado:** `Friend`, `DmChannel.unread`; **prévia da última mensagem** em `DmChannel` (texto curto) e **em que call cada amigo está** (pra coluna "Agora").

### Mensagem privada — `#proto/dm`
- Igual ao canal, com avatar e status no cabeçalho, Ligar e Chamada de vídeo, e o perfil à direita.
- **Precisa de dado:** `call.ring` e afins (ligação na conversa, roadmap 1.0).

### Criar ou entrar num servidor — `#proto/create-server`, `#proto/create-server-form`, `#proto/join-server`
- O "+" do trilho abre a escolha: Criar meu servidor / Entrar com convite.
- Criar: ícone (tracejado, clica pra escolher) e nome; Voltar e Criar.
- Entrar: código ou link em mono; prévia do servidor (ícone, nome, online · membros, quem convidou) antes de entrar.
- **Precisa de dado:** `InvitePreview` (já tem `memberCount` e `inviter`); **quantos online** é opcional.

### Configurações do servidor — `#proto/server-settings` (e `-roles`, `-members`, `-invites`, `-bans`, `-audit`)
- Mesma tela cheia das configurações do app. Navegação: Visão geral, Cargos, Membros, Convites, Banimentos, Registro de auditoria (só o que a pessoa pode ver).
- **Visão geral:** ícone (trocar/remover) e nome; notificação padrão; zona de perigo (Transferir, Excluir). Mudança pendente mostra a barra "Você tem alterações não salvas" (Desfazer / Salvar) presa embaixo.
- **Cargos:** lista à esquerda (arrastar pra ordenar, cor, quantos têm), editor à direita: nome, cor (amostras + sem cor), mostrar separado, qualquer um pode mencionar, e permissões por grupo (Geral, Mensagens, Voz, Moderação) com uma linha de explicação só nas que precisam. Administrador avisa "Dê só pra quem confia muito".
- **Membros:** busca, filtro por cargo, linhas com nome (cor do cargo), nome de usuário, cargos, data de entrada, menu de ações.
- **Convites:** criar (vale por, usos) e lista ativa com código, quem criou, usos, quando vence, copiar e revogar.
- **Banimentos:** quem, motivo, por quem e quando; Desbanir.
- **Auditoria:** filtros por ação e por pessoa; linhas com ícone colorido pelo tipo, "Fulano fez tal coisa em tal lugar", detalhe e quando.
- **Precisa de dado:** `Role` com `permissions` (bits do `P`), `Invite`, `Ban`, `AuditEntry`; o texto de cada ação sai do `action` + nomes resolvidos.

### Conta — `#proto/account` (e `-devices`, `-password`, `-privacy`)
- As configurações do app ganham "Conta" em cima (Perfil, Aparelhos, Senha, Privacidade) e "App" embaixo (as páginas de hoje); Sair da conta no fim.
- **Perfil:** foto, nome de exibição, nome de usuário (com @, mono, regra numa linha), sobre mim (contador), cor do perfil; prévia ao vivo do cartão (desce pra baixo em janela pequena).
- **Aparelhos:** cada sessão com ícone, onde e quando; "Este aparelho"; Sair por aparelho; Sair dos outros.
- **Senha:** atual, nova (medidor de força), repetir (erro embaixo); trocar desconecta os outros.
- **Privacidade:** quem pode mandar mensagem privada (Qualquer pessoa / Quem está nos meus servidores / Só amigos), Bloqueados, Baixar meus dados, Excluir conta.
- **Precisa de dado:** `SessionInfo` (o tipo do aparelho pro ícone pode sair do texto `device`), `DmPolicy`, lista de bloqueados; rotas pra exportar dados e excluir conta (roadmap 1.0).

### Kit — `#proto/kit`
Galeria de todos os componentes e tokens, pra conferir de olho quando mudar algo no kit.

## Personalização do perfil

O "Nitro" do Resenha, pra todo mundo. Tudo opcional; sem nada, o perfil fica como sempre foi.

- **Cartão** (`ui/profile/ProfileShell.svelte`): tema em duas cores vira o fundo em degradê, escurecido (40% da cor sobre o fundo) pro texto branco continuar legível; a principal vai até o avatar e a de destaque embaixo. Banner (imagem 5:2, pode ser GIF) no topo; sem banner, a cor do perfil, senão a principal do tema. `--card-cut` é a cor atrás do avatar, pro recorte acompanhar o tema.
- **Foto animada**: no cartão e na prévia ela anima; nas listas (mensagens, membros, conversas, dock) aparece o primeiro quadro, que o app gera e manda junto. Passar o mouse na mensagem ou no membro anima a foto e a moldura.
- **Molduras** (`kit/AvatarDecoration.svelte`): SVG/CSS próprios, 25% maiores que o avatar (neon, aurora, fones, estrelinhas, chamas, flores, coroa, gatinho). No cartão animam sempre, devagar; nas listas, só no hover.
- **Efeitos** (`ui/profile/ProfileEffect.svelte`): partículas leves só de CSS por cima do cartão (confete, neve, brilhos, corações, bolhas, vaga-lumes). Somem com `prefers-reduced-motion`.
- **Nome**: fonte (Clássica = Fraunces, Redonda = Fredoka, Cursiva = Pacifico, Pixel = Silkscreen, todas OFL e empacotadas) e efeito (degradê com as cores do perfil, neon). As cores são clareadas até dar contraste no fundo escuro, e o `line-height: 1` do nome estilizado não muda a altura da linha no chat (`.styled-name` no `app.css`).
- **Onde aparece**: cartão de perfil, painel da conversa privada, prévia nas configurações, mensagens e lista de membros. A galeria `#proto/profile-style` mostra tudo com dados de exemplo.
- **Fundador (só o dono do Resenha)**: selo (`kit/FounderBadge.svelte`: medalhão violeta e rosa com borda dourada e o balão da marca; brilha só no hover) ao lado do nome nas mensagens, na lista de membros, no cartão, na lista da call e nos quadros da call; moldura "Fundador" (anel nas cores do app, louros e órbita dourados, medalhão embaixo); nome "Holográfico" (brilho que corre pelas letras, parado nas listas e animado no hover e no cartão, `.holo-play`); som próprio ao entrar na call (`founder-join`, medido junto com os outros) e o nome dele entra com um brilho na lista da call. As opções exclusivas só aparecem pra ele nas configurações.
- **Pioneiro (a primeira pessoa que chegou depois do dono)**: o mesmo esquema nas cores do mar. Selo (medalhão azul e verde-água, borda prateada, um coração branco com chifrinhos vermelhos de diabo, como diz o texto); moldura "Pioneiro" (anel azul com brilho, um cometa dando a volta e o mesmo coração com chifrinhos preso no alto do anel, batendo); nome "Horizonte" (nascer do sol sobre o mar passando devagar pelas letras; parado nas listas, anima no hover e no cartão); som `pioneer-join` e o brilho de chegada na call em prata e azul. O selo diz "Melhor amigo do dono do Resenha, o cara mais pika que já conheci. Às vezes puto demais, às vezes puta demais." (texto do dono). O dono vê e troca quem é em Configurações → Plataforma ("Tornar melhor amigo"). O melhor amigo também abre a Plataforma, só com os números (contas, servidores, convites ativos, espaço e mídia do mês), sem o cadastro nem a lista de contas.

## Acessibilidade

- Foco visível em tudo (anel azul de 2 px, com folga de 2 px; campos ganham o `--focus-ring`).
- Botão de ícone sempre com nome (`label`), que também é a dica.
- Status com forma, não só cor. Ping com o número na dica e em texto escondido pra leitor de tela.
- Contraste: texto principal ~17:1, secundário ~8:1, apagado ~5:1; botão principal 4,6:1 (branco no azul).
- Modais, menus, configurações e imagem ampliada ficam com o foco e devolvem pra onde estava (`kit/focus.ts`); Esc fecha só a camada de cima.
- Ir pra uma conversa (Ctrl+K, aviso do sistema, ligação atendida) sai das configurações; com algo por salvar, a tela fica e a barra de salvar chacoalha (`closeScreens` em `lib/ui.svelte.ts`).
- Animações curtas e desligadas com `prefers-reduced-motion`.

## Checklist de tela nova

- [ ] Só tokens do `app.css` e componentes do kit (nada de cor, raio ou tempo solto).
- [ ] Nenhum controle repetido em outro lugar da mesma tela.
- [ ] Botões no mesmo lugar em todos os estados; conferido na janela mínima (940 × 560).
- [ ] Todo texto revisado com o guia: rótulo curto, uma linha de descrição no máximo, vocabulário fixo.
- [ ] Ícones pelo `Icon`; botões de ícone com `label`.
- [ ] Estado vazio, carregando e erro desenhados.
- [ ] Captura conferida (e2e com `RESENHA_SHOTS` ou `test/proto-shots.mjs`).

## Notas pra quem mexe na lógica

- `settings.compressImages` não aparece mais na interface e o compositor sempre diminui a imagem; o campo pode sair de `lib/settings.svelte.ts` quando for conveniente.
- Os rótulos de atalho exibidos ficam na página de Atalhos (`ui/settings/ShortcutsPage.svelte`); `lib/shortcuts.ts` continua igual.
- O e2e acha os elementos pelos nomes acessíveis (`getByRole('button', { name })`), não mais por `title`. Espera o login por `.shell[data-status=open]`.
