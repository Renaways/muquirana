# APK Android — Controle Financeiro

O app inteiro numa WebView, com o Flask rodando **dentro do mesmo processo** em
`127.0.0.1`. Não há servidor em máquina nenhuma, não há rede envolvida, não há
tela nativa: o Kotlin existe só pra subir o CPython, hospedar a WebView e cobrir
as duas coisas que uma WebView não faz sozinha (escolher arquivo pra upload,
salvar download).

**Não há uma segunda cópia do app aqui dentro.** `app.py`, `static/` e
`templates/` são espelhados do projeto pelo Gradle a cada build (tarefa
`sincronizarPython` em `app/build.gradle`). Corrigir um bug no projeto corrige no
APK; não existe versão Android do código pra ficar pra trás.

---

## O que já compila, e o que ainda não foi executado

**Isto compila.** `./gradlew assembleDebug` fecha com BUILD SUCCESSFUL e produz
`app/build/outputs/apk/debug/app-debug.apk` (~46 MB). O `java` do PATH não serve
(não há JDK solto nesta máquina) — quem tem o JDK é o Android Studio, então a
linha que funciona é:

```bash
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleDebug
```

O que continua **sem nunca ter rodado num aparelho** é o comportamento em
execução: o `WorkManager` acordando nos horários certos, a notificação nativa
aparecendo na barra e o diálogo de permissão do Android 13. Compilar prova que a
API existe e que os tipos batem; não prova nenhuma dessas três. A seção *O que
conferir no primeiro build* abaixo nasceu antes de o primeiro build dar certo, e
vale hoje como lista do que observar na primeira INSTALAÇÃO.

O que **foi** verificado de verdade, rodando:

| O quê | Como |
|---|---|
| `servidor.py` sobe o Flask e devolve a porta | executado no Mac: `GET /login` → 200, formulário de criar conta presente |
| O banco vai pro diretório certo | `CF_DATA_DIR` respeitado; `data/financeiro.db` do projeto não foi tocado |
| `iniciar()` é idempotente | segunda chamada devolve a mesma porta, sem subir outro servidor |
| Toda dependência tem origem no Android | `pillow`, `cryptography`, `markupsafe` → HTTP 200 no repositório do Chaquopy; o resto é puro Python |
| `pypdfium2` não é necessário | medido: importar pdfplumber + `extract_text()` + `extract_words()` nunca coloca `pypdfium2` em `sys.modules` |
| `app.py` roda em Python 3.12 | `py_compile` ok; nada de `distutils`/`imp`/`utcnow` |
| O Kotlin compila | `assembleDebug` → BUILD SUCCESSFUL, com `compileDebugKotlin` executado (não cacheado) |
| O que mudou está DENTRO do APK | `app.pyc`/`tarefas.pyc` desmontados de `assets/chaquopy/app.imy`: `sessao_expirada`, `canal_ativo`, `notificacoes_sistema_pendentes`, `notificacao_do_sistema`, `canal_sistema_ligado` presentes; `res/drawable/ic_notificacao.xml` empacotado e `POST_NOTIFICATIONS` no manifesto mesclado |
| Nenhum banco vaza pro APK | `unzip -l app-debug.apk` não acha `.db` nenhum, mesmo com `data/financeiro-demo.db` já existindo no projeto |

---

## Pré-requisitos

1. **Android Studio** (traz JDK, SDK e Gradle juntos) — é o download grande,
   ~10 GB com a imagem de emulador. Só ele resolve o que falta nesta máquina.
2. **Python 3.12 local**, que já existe aqui em `/opt/homebrew/bin/python3.12`.
   O Chaquopy 17 exige que o `buildPython` tenha **exatamente** o mesmo
   major.minor do Python do app — 3.12 dos dois lados. (O `python3` padrão da
   máquina é 3.9 e **não serve**: o Chaquopy 17 removeu 3.8 e 3.9.)

## Compilar

```bash
cd android && ./gradlew assembleDebug
```

O APK sai em `android/app/build/outputs/apk/debug/app-debug.apk`.

Com o aparelho plugado e depuração USB ligada:

```bash
cd android && ./gradlew installDebug
```

> O `gradlew` (wrapper) não está aqui — ele nasce quando você abre a pasta
> `android/` no Android Studio pela primeira vez, ou com `gradle wrapper` se
> tiver o Gradle no PATH.

---

## O que conferir no primeiro build

Em ordem de probabilidade:

1. **A linha do `pip`.** `install 'pdfplumber', '--no-deps'` depende de o
   Chaquopy repassar argumentos soltos pro pip. Se ele reclamar, o plano B é
   `options '--no-deps'` num bloco `pip` separado, ou baixar o wheel do
   pdfplumber e usar `install file://...`. O que **não** pode acontecer é
   pdfplumber entrar com dependências: aí o pip vai atrás de `pypdfium2`, que não
   tem wheel de Android em lugar nenhum, e o build morre.
2. **Os fontes não-Python chegam?** O Chaquopy empacota o `srcDir` inteiro, mas
   `static/` e `templates/` não são `.py`. Se o Flask reclamar de
   `TemplateNotFound`, é isto — a saída é mover os dois pra `src/main/assets/` e
   extraí-los no `MainActivity`, apontando `Flask(__name__, template_folder=…,
   static_folder=…)` pro destino.
3. ~~**Versões do AGP e do plugin Kotlin.**~~ **JÁ ACONTECEU e está corrigido.** O
   primeiro sync morreu com `Cannot add extension with name 'kotlin', as there is
   an extension already registered with that name`. Causa: o **AGP 9.0 passou a
   trazer Kotlin embutido e ligado por padrão**, então aplicar
   `org.jetbrains.kotlin.android` por cima faz os dois disputarem a extensão
   `kotlin`. A correção foi tirar o plugin da raiz e do módulo, e tirar junto o
   `kotlinOptions` (DSL do plugin removido) — sem substituto, porque o `jvmTarget`
   passa a herdar de `compileOptions.targetCompatibility`. Não reintroduza o
   plugin: `android.builtInKotlin=false` faria o sync passar, mas some no AGP 10.
4. **Download.** O trecho do `MediaStore` é o menos exercitado. Se falhar, o
   caminho de fallback (`getExternalFilesDir`) já está lá — o arquivo fica no
   armazenamento do app em vez da pasta Downloads.

---

## A regra que não pode ser afrouxada

`data/financeiro.db` **nunca** entra no APK. É o histórico financeiro inteiro
mais o token do Telegram, o da brapi, a chave da OpenRouter e a `secret_key` que
assina a sessão. Mandar o APK pra outra pessoa com esse arquivo dentro é mandar o
extrato junto.

Por isso a tarefa `sincronizarPython` usa **lista de inclusão** (`app.py`,
`static/**`, `templates/**`) e não de exclusão: uma pasta nova criada amanhã fica
de fora por padrão, em vez de entrar até alguém lembrar de excluí-la. As linhas
`exclude` que vêm depois são redundância deliberada.

Quem instalar o APK começa com banco vazio, cria a própria conta na primeira
abertura e cai na tela de boas-vindas (ver *Primeiro uso* no `CLAUDE.md`).

## As tarefas agendadas

Os quatro timers do systemd (`deploy/*.timer`) viram trabalho do `WorkManager`,
nas mesmas horas:

| Tarefa | Hora | Precisa de rede |
|---|---|---|
| `vencimentos` | 08:00 | sim |
| `sistema` | 08:00 | não |
| `resumo_quinzenal` | 08:05 | sim |
| `resumo_mensal` | 20:00 | sim |
| `backup` | 03:00 | não |

`sistema` é a única que **não** tem timer equivalente no servidor: ela é a
notificação na barra do Android, e existe porque a **WebView não implementa a
Notification API** — o módulo web que faz isso (`js/notificacoes-sistema.js`)
funciona no navegador e no PWA, mas dentro do APK `Notification` nem existe no
`window`. Sem ela, o interruptor "Neste aparelho" (Configurações →
Notificações) seria um botão sem efeito justamente no aparelho onde o app mais
vive. Ver `Notificacoes.kt`.

Ela é tarefa PRÓPRIA, e não um apêndice de `vencimentos`, porque os dois canais
são independentes por definição: pendurada na outra, uma falha de rede ao falar
com o Telegram derrubaria junto o aviso que nem sai do aparelho — e com
`Result.retry()`, calaria o dia inteiro. Também é a única cujo retorno o Kotlin
**interpreta** em vez de só registrar (vem o texto pronto da notificação, ou
vazio); por isso ela entra por `tarefas.notificacao_do_sistema` e não por
`tarefas.rodar`, pra essa diferença ficar visível dos dois lados.

**As três primeiras não decidem nada** — disparam todo dia e é a rota que resolve
se há o que mandar ("só nos dias 1 e 15", "só no último dia do mês", "só se houver
algo vencendo"). Isso já era assim no servidor, está escrito nas descrições dos
`.timer`, e manter é o que impede o Android de virar uma segunda implementação do
calendário. O Kotlin (`Agenda.kt`) só sabe nome e hora; o resto é `tarefas.py`,
que chama a mesma rota HTTP com o mesmo `cron_token` do `deploy/notificar.sh`.

Duas diferenças em relação ao servidor, as duas deliberadas:

- **A hora escorrega.** `PeriodicWorkRequest` promete "uma vez por dia", não "às
  8h em ponto" — o Android agrupa despertares e o Doze adia com a tela apagada. Pra
  um aviso de conta vencendo isso não muda nada. O comentário no fim de `Agenda.kt`
  explica por que não usei o padrão que segura melhor o horário (ele tem uma
  armadilha de auto-cancelamento que eu não teria como testar daqui).
- **O aviso espera conexão em vez de falhar.** A restrição de rede faz o
  WorkManager segurar a tarefa até haver internet. No servidor, o `curl` das 8h com
  a internet fora simplesmente errava e o alerta daquele dia se perdia.

O backup usa a **API de backup do sqlite** em vez do `cp` do `backup.sh`: no
servidor a cópia roda às 3h sem ninguém usando, mas num celular o app pode estar
aberto na mão da pessoa quando o job dispara, e copiar o arquivo no meio de uma
transação traria um banco quebrado. Mantém as 30 cópias mais recentes, igual ao
script, e avisa por Telegram se falhar.

Testado no Mac, rodando `tarefas.py` direto: as três rotas responderam certo com
banco novo (inclusive "hoje não é dia de resumo quinzenal"), o backup gerou um
arquivo que passa no `PRAGMA integrity_check` com as tabelas do app dentro, e a
rotação cortou 6 cópias pra 3 mantendo as mais novas. O que **não** foi testado é
o `WorkManager` **disparando sozinho no horário** — só o tempo mostra.

**A notificação nativa, essa foi verificada no aparelho** (S23 Ultra, Android 16,
28/08/2026): o diálogo de permissão apareceu ao abrir o app e o callback logou
`CF.Notificacao: permissão concedida`; o botão "Mostrar notificação de teste"
postou de verdade, com o `dumpsys notification` confirmando
`id=1001 channel=cf-vencimentos flags=AUTO_CANCEL`, título
`🧪 Exemplo · 1 conta atrasada` e `bigText` de várias linhas. `cf-sistema` entrou
como 5º job agendado.

Uma armadilha ao tentar forçar o job pra testar:
`adb shell cmd jobscheduler run -f <pkg> <id>` num trabalho PERIÓDICO faz o
WorkManager re-enfileirar com um `system_id` novo **sem rodar o worker**. O id
mudando (7→8→9) parece execução e não é — quem denuncia é o `last_enqueue_time`
parado e a ausência de log `CF.Tarefa`. Que o worker roda de verdade está provado
por outro caminho: o backup diário gerou sozinho
`files/dados/backups/financeiro-20260828-083926.db`. Pra mapear nome→job id:
puxe `no_backup/androidx.work.workdb` com `adb exec-out run-as` e junte
`WorkName` + `SystemIdInfo`.

### A permissão de notificação

`POST_NOTIFICATIONS` é pedida na ABERTURA do app, e não no momento em que o
interruptor é ligado — o interruptor mora dentro da WebView, e alcançá-lo
exigiria disparar um diálogo de Activity a partir de uma chamada que chega numa
thread do JS, pra mover uma pergunta que o sistema já faz uma vez na vida do app.

(A ponte `window.CFNativo` passou a existir depois, pelo botão "Mostrar
notificação de teste" — mas pedir permissão por ela continua não valendo a pena,
pelo motivo acima.)

O que sobrou do "peça em contexto": o diálogo só aparece pra quem tem o canal
LIGADO, e quem responde "o que é ligado" continua sendo o servidor (`canal_ativo`
em `app.py`, lido via `tarefas.canal_sistema_ligado`) em vez de uma segunda regra
em Kotlin. Quem desligou o canal nas Configurações nunca vê o diálogo.

## A sessão que não sobrevivia ao fechar o app

Anterior à biometria, e o bug mais caro que esta rodada encontrou: o
`CookieManager.getInstance().flush()` em `MainActivity`.

A sessão do Flask é um cookie e o cookie mora na WebView. O Chromium só grava o
armazenamento em disco de vez em quando, e fechar o app pelo multitarefas é um
SIGKILL — o que ainda estava em memória se perde. Medido aqui: o arquivo
`app_webview/Default/Cookies` ficou com a data da INSTALAÇÃO, sem nunca registrar
um login feito minutos depois.

```bash
adb shell 'run-as com.rena.financeiro ls -la app_webview/Default/Cookies'
```

O sintoma engana porque cada peça isolada está certa — o login funciona, o prazo é
de 7 dias, o `secret_key` persiste em `config` — e mesmo assim toda abertura cai na
tela de senha. Ficou invisível por meses porque nada acontecia ANTES do login pra
deixar o custo à vista; com a tranca biométrica virou "digital E senha, toda vez",
que é o pior dos dois mundos, e foi por aí que apareceu.

Grava em dois lugares: `onPageFinished` (numa SPA ele dispara pouco — a tela de
login e a casca do app —, e a volta do login é uma dessas) e `onStop`, este fora do
`if` da tranca, porque o cookie precisa ser gravado com ou sem biometria ligada.

## A tranca de abertura (biometria)

Configurações → Conta → "Pedir digital ao abrir". `Biometria.kt` + o ciclo de vida
em `MainActivity.kt`.

**O que ela NÃO é.** Não é um segundo login. Não fala com o Flask, não cria nem
derruba sessão e não sabe a senha — quem autentica continua sendo usuário/senha em
`/login`, com a sessão valendo `SESSAO_DIAS`. Isto é uma tranca por CIMA da tela.
O buraco que ela fecha é o que a sessão de 7 dias abre justamente por durar 7
dias: quem pega o celular destravado abre o app e lê tudo, sem nunca ver uma tela
de senha. Ligar a tranca não protege `financeiro.db` contra mais nada — ele
continua sendo um arquivo em `filesDir`.

**`FragmentActivity`, e o susto que vem com ela.** O `BiometricPrompt` monta o
diálogo como fragmento e por isso exige uma `FragmentActivity`. A `MainActivity` já
foi `AppCompatActivity` e virou `ComponentActivity` DE PROPÓSITO, porque a
decoração do AppCompat comia os insets e o título colava no relógio.
`FragmentActivity` fica no meio-termo: traz o gerenciador de fragmentos e não traz
o `AppCompatDelegate`, que era o culpado. Se o recuo das barras voltar a errar num
aparelho, é a primeira coisa a olhar.

**O ciclo de vida é o trabalho de verdade**, e é o que uma implementação ingênua
erra: uma trava só no `onCreate` não tranca nada, porque o Android mantém a
Activity viva e voltar do launcher reabre a tela já aberta, com o saldo à mostra.
A divisão entre os três ganchos não é gosto:

| gancho | faz | por quê aí |
|---|---|---|
| `onPause` | sobe o véu | é o último momento antes de o Android tirar o retrato do multitarefas — assim o retrato sai do véu, e não do extrato |
| `onStop` | marca a hora da saída | `onPause` também dispara com o seletor de arquivo aberto por cima, e ali não se saiu do app |
| `onResume` | decide se pede | depois de o véu já estar de pé, nunca antes |

**`pedindo` e `desistiu` existem por causa do Android 9 e 10**, onde o próprio
diálogo do sistema pausa e retoma a Activity. Sem `pedindo`, retomar chamaria
`pedirDigital()` por cima do diálogo aberto; sem `desistiu`, cancelar o diálogo
dispararia `onResume`, que o reabriria na hora — e a pessoa nunca conseguiria
cancelar. Nenhum dos dois aparece num aparelho moderno, que é exatamente por que
eles precisam estar escritos aqui.

**Aparelho sem digital NEM PIN cadastrado não tranca**, mesmo com a preferência
ligada (`Biometria.estado() == OK` é condição pra `exigeDigital`). Trancar ali
deixaria a pessoa do lado de fora do próprio histórico financeiro, sem nenhum
caminho de volta dentro do app. Pela mesma razão o `DEVICE_CREDENTIAL` entra junto
com a digital (dedo molhado, sensor sujo, digital apagada nos ajustes) e o
`authenticate` é chamado dentro de um `try`. O que a pessoa vê quando isso
acontece é a legenda da linha em Configurações, que lê o mesmo estado pela ponte
`CFNativo.biometriaEstado()`.

A combinação de autenticadores tem desvio por versão e ele é obrigatório:
`BIOMETRIC_STRONG|DEVICE_CREDENTIAL` é RECUSADA no Android 9 e 10 (a própria
androidx.biometric estoura ao montar o `PromptInfo`). Abaixo do 11 vai
`BIOMETRIC_WEAK|DEVICE_CREDENTIAL`, que passa em todas as versões — e não afrouxa
nada aqui, porque `STRONG` só muda de figura quando a digital destranca uma CHAVE
do Keystore, e esta tranca não guarda chave nenhuma.

**A preferência é lida na abertura, síncrona** (`tarefas.biometria_ligada`), ao
contrário de `canal_sistema_ligado`, que roda numa thread. A resposta decide o
primeiro quadro: numa thread existiria o quadro em que o extrato aparece e só
depois é coberto. Consequência visível: ligar o interruptor não tranca a tela que
já está aberta, vale na próxima abertura — e a tela diz isso num toast.

**O que ainda não rodou num aparelho**: tudo acima. Compilar prova que os tipos
batem. Não prova o diálogo aparecendo, a carência de 30s, o retrato do
multitarefas saindo preto, nem o caminho "cancelei e apertei Desbloquear".

## O que não existe no aparelho

- **A pasta `Extrato/`** e a tela "importar do disco" que a lê. Degrada sozinho:
  `_extrato_arquivos_locais()` devolve lista vazia quando o diretório não existe,
  sem erro.
- **Acesso de outro aparelho.** O `host="0.0.0.0"` do `app.py` é o que hoje deixa
  você abrir do celular; dentro do APK o servidor vive e morre com o processo do
  app.
