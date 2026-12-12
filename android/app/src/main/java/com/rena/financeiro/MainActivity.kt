package com.rena.financeiro

import android.Manifest
import android.content.ContentValues
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import android.util.Log
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnLayout
import androidx.fragment.app.FragmentActivity
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * O app inteiro é uma WebView apontada pro Flask que roda dentro deste mesmo
 * processo, em 127.0.0.1. Não há tela nativa nenhuma: o Kotlin existe só pra
 * (1) subir o Python, (2) hospedar a WebView e (3) fazer as duas coisas que uma
 * WebView não faz sozinha — escolher arquivo pra upload e salvar download.
 *
 * Esses dois últimos não são luxo: o app tem 7 rotas que recebem arquivo
 * (importar extrato, 3 de fatura/relatório PDF, restaurar backup) e 2 que
 * mandam arquivo (baixar backup .db, exportar CSV). Sem eles, "Restaurar
 * backup" e "Baixar backup agora" — o único backup que este app tem — ficam
 * inertes e sem dizer por quê.
 *
 * POR QUE FragmentActivity, e não ComponentActivity: o BiometricPrompt exige uma
 * FragmentActivity — ele monta o diálogo como fragmento. Esta classe já foi
 * AppCompatActivity e virou ComponentActivity de propósito, porque a decoração do
 * AppCompat comia os insets e o título colava no relógio (ver
 * aplicarRecuoDasBarras). FragmentActivity fica no meio: traz o gerenciador de
 * fragmentos e NÃO traz o AppCompatDelegate, que era o culpado. Se o recuo das
 * barras voltar a errar, é aqui que se olha primeiro.
 */
class MainActivity : FragmentActivity() {

    private lateinit var web: WebView
    private var escolhaArquivo: ValueCallback<Array<Uri>>? = null

    // --- a tranca de abertura (ver Biometria.kt) ---
    private val veu by lazy { criarVeu() }
    private lateinit var veuAviso: TextView
    private lateinit var veuBotao: Button
    /** Preferência da conta E aparelho capaz. Só isto liga o resto. */
    private var exigeDigital = false
    private var destravado = false
    private var pedindo = false
    /** O diálogo foi fechado sem autenticar; espera o botão em vez de reabrir. */
    private var desistiu = false
    private var saiuEm = 0L

    private companion object {
        /** Sair pra copiar um valor no WhatsApp e voltar não pode pedir digital de
         *  novo — mas 'entreguei o celular pra alguém' também não pode caber na
         *  janela. 30s é o meio-termo, e é o que outros apps de banco usam. */
        const val CARENCIA_MS = 30_000L
    }

    private val seletorArquivo =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            val uris = WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data)
            escolhaArquivo?.onReceiveValue(uris)
            escolhaArquivo = null
        }

    // A resposta não muda nada aqui: negar só significa que o canal "Neste
    // aparelho" fica calado NESTE aparelho, e a tela de Configurações já diz isso.
    // O registro precisa existir mesmo assim — `launch` sem contrato registrado
    // estoura.
    private val pedirNotificacao =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { concedida ->
            Log.i("CF.Notificacao", "permissão ${if (concedida) "concedida" else "negada"}")
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // filesDir é o armazenamento privado do app: sobrevive a atualização do
        // APK, some na desinstalação, e nenhum outro app enxerga. É pra lá que
        // CF_DATA_DIR aponta (ver servidor.py e DATA_DIR em app.py).
        val dirDados = File(filesDir, "dados").apply { mkdirs() }.absolutePath

        // ANTES do Python: uma falha ao subir o Chaquopy é justamente o crash que
        // ninguém consegue investigar depois, e instalar isto adiante deixaria de
        // fora a janela em que ele mais serve.
        Diagnostico.instalar(dirDados)

        if (!Python.isStarted()) Python.start(AndroidPlatform(this))
        val porta = Python.getInstance()
            .getModule("servidor")
            .callAttr("iniciar", dirDados)
            .toInt()
        val base = "http://127.0.0.1:$porta"

        // A WebView vai DENTRO de um contêiner, e não direto como content view.
        // O recuo das barras vira MARGEM dela — ver aplicarRecuoDasBarras().
        web = WebView(this)
        val raiz = FrameLayout(this)
        raiz.setBackgroundColor(Color.BLACK)
        raiz.addView(
            web,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(raiz)

        // --- a tranca de abertura ---
        // Lido AQUI, síncrono, e não numa thread como canal_sistema_ligado: a
        // resposta decide o primeiro quadro. Numa thread existiria o quadro em que
        // o extrato aparece e só depois é coberto — que é exatamente o que a
        // tranca serve pra impedir.
        val querTranca = try {
            Python.getInstance().getModule("tarefas")
                .callAttr("biometria_ligada", dirDados).toBoolean()
        } catch (e: Exception) {
            // Preferência ilegível não pode virar app trancado sem saída.
            Log.e("CF.Biometria", "não consegui ler a preferência", e)
            false
        }
        // A preferência é da CONTA; a capacidade é do APARELHO. Aparelho sem
        // digital nem PIN cadastrado NÃO tranca — trancar ali deixaria a pessoa do
        // lado de fora do próprio histórico financeiro, sem caminho de volta
        // dentro do app. Quem explica isso é a legenda em Configurações, que lê o
        // mesmo estado pela ponte.
        val estadoAparelho = Biometria.estado(this)
        exigeDigital = querTranca && estadoAparelho == Biometria.OK
        // Este log não é depuração temporária: sem ele, "liguei e não trancou" não
        // tem NENHUM sintoma — nem erro, nem tela, nem nada. Foi exatamente assim
        // que a primeira instalação falhou, e a única forma de saber por quê era
        // recompilar com um log. Ele fica.
        Log.i("CF.Biometria", "preferência=$querTranca aparelho=$estadoAparelho -> tranca=$exigeDigital")
        if (exigeDigital) {
            raiz.addView(
                veu,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT
                )
            )
        }

        // --- as barras do sistema ---
        // Do Android 15 (targetSdk 35) em diante o app desenha de ponta a ponta por
        // padrão, então a WebView passa POR BAIXO do relógio em cima e da barra de
        // gestos embaixo. Na primeira instalação isso apareceu como o título
        // colado no relógio e o "Acumulado do ano" cortado pela barra de abas.
        //
        // O CSS do app já resolve isso em Safari com env(safe-area-inset-*) — mas a
        // WebView do Android não preenche essas variáveis sozinha, mesmo com
        // viewport-fit=cover no <meta>. Então quem afasta é o Kotlin: mede o recuo
        // real das barras (mais o recorte da câmera) e transforma em padding da
        // própria WebView.
        //
        // A alternativa seria injetar os valores como custom properties e deixar o
        // conteúdo passar por baixo de barras translúcidas. Fica mais bonito, mas
        // depende de o CSS de dois temas cooperar — e o que estava quebrado aqui era
        // legibilidade, não estética.
        window.decorView.setBackgroundColor(Color.BLACK)   // os dois temas são quase pretos
        // Ícones claros nas barras até a página dizer o modo (corDasBarras). O tema
        // DayNight, que existe pra WebView responder prefers-color-scheme, pediria ícones
        // escuros com o celular no claro — invisíveis sobre este fundo preto.
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        aplicarRecuoDasBarras()

        web.settings.apply {
            javaScriptEnabled = true
            // Obrigatório, não opcional: o app guarda a preferência de privacidade
            // (o olho do cabeçalho) e o carimbo de versão dos estáticos em
            // localStorage. Sem DOM storage o script de auto-atualização no topo do
            // index.html cai no catch e desiste, e o olho esquece o estado.
            domStorageEnabled = true
        }

        // Tudo é 127.0.0.1, então não há navegação externa legítima. Manter dentro
        // da WebView evita que um link qualquer jogue a pessoa no navegador e a
        // sessão fique lá fora.
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest) =
                req.url.host != "127.0.0.1"

            // ---------------------------------------------------------------
            // Sem este flush, a sessão de 7 dias vale ZERO dias dentro do APK
            // ---------------------------------------------------------------
            // A sessão do Flask é um cookie, e o cookie mora na WebView. O
            // Chromium só grava o armazenamento de cookies em disco de vez em
            // quando, e fechar o app pelo multitarefas é um SIGKILL: o que ainda
            // estava em memória se perde. Resultado medido no S23 Ultra — o
            // arquivo `app_webview/Default/Cookies` ficou com a data da
            // INSTALAÇÃO, sem nunca registrar o login feito minutos depois.
            //
            // O sintoma engana feio, porque tudo parece certo: o login funciona,
            // a sessão dura 7 dias, `SESSION_REFRESH_EACH_REQUEST` está no lugar
            // — e mesmo assim TODA abertura do app cai na tela de senha. Ficou
            // invisível por meses porque não havia nada antes do login pra
            // deixar o custo à vista; com a tranca biométrica virou "digital E
            // senha, toda vez", que é o pior dos dois mundos.
            //
            // Aqui é o momento certo: numa SPA o onPageFinished dispara pouco —
            // a tela de login e a casca do app —, e o login é justamente uma
            // dessas. O flush do onStop cobre o resto.
            override fun onPageFinished(v: WebView, url: String) {
                CookieManager.getInstance().flush()
            }
        }

        // A ponte JS -> nativo. É a ÚNICA que existe, e nasceu por um motivo que
        // não tinha substituto: a Notification API não está implementada na WebView,
        // então o botão "Mostrar notificação de teste" (Configurações →
        // Notificações) não tinha como mostrar nada justamente no aparelho onde o
        // aviso é nativo — nem o usuário nem um teste conseguiam verificar o
        // recurso sem esperar o job das 8h do dia seguinte.
        //
        // Por que é seguro o bastante: a WebView só carrega 127.0.0.1 (garantido
        // pelo shouldOverrideUrlLoading acima), então quem chama é sempre página
        // do próprio app; do Android 17 em diante só métodos anotados com
        // @JavascriptInterface ficam visíveis, e são estes dois; e o pior que a
        // ponte faz é desenhar uma notificação com um texto — que é exatamente o
        // recurso que ela serve. Nada de arquivo, banco ou permissão passa por aqui.
        //
        // O TEXTO não é inventado aqui nem no JS: vem de
        // /api/notificacoes/sistema/pendentes, o mesmo lugar de onde o WorkManager
        // tira o dele. A ponte só desenha.
        //
        // O terceiro método (`biometriaEstado`) entrou pela mesma regra: a legenda
        // do interruptor da tranca precisa dizer a verdade sobre ESTE aparelho, e
        // "tem digital cadastrada?" não é pergunta que o JS saiba responder. Ele é
        // só de LEITURA e não devolve segredo nenhum — no máximo diz que o celular
        // não tem leitor de digital.
        web.addJavascriptInterface(PonteNativa(), "CFNativo")

        // Upload: sem isto o <input type="file"> não abre nada e o toque na linha
        // "Arquivo" simplesmente não responde.
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                v: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                escolhaArquivo?.onReceiveValue(null)
                escolhaArquivo = callback
                return try {
                    seletorArquivo.launch(params.createIntent()); true
                } catch (e: Exception) {
                    escolhaArquivo = null; false
                }
            }
        }

        // Download: /api/backup e /api/export/lancamentos.csv exigem sessão, e a
        // sessão é um cookie que vive na WebView. Por isso NÃO dá pra entregar a
        // URL pro DownloadManager do Android: ele baixa de outro processo, sem o
        // cookie, e traria a página de login em vez do banco.
        web.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
            val cookie = CookieManager.getInstance().getCookie(url)
            val nome = nomeDoArquivo(contentDisposition, url)
            thread { baixar(url, cookie, nome, mimeType) }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // Trancado, "voltar" fecha o app. Deixar a WebView navegar por trás
                // do véu mudaria a tela que a pessoa vai encontrar ao destravar.
                if (exigeDigital && !destravado) return finish()
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        web.loadUrl(base)

        // Permissão de notificação (Android 13+). Pedida na ABERTURA, e não no
        // momento em que o interruptor é ligado — mesmo agora que a ponte existe.
        // Ela é deliberadamente só de notificação (perguntar e desenhar); pedir
        // permissão por ali significaria disparar um diálogo de Activity a partir
        // de uma chamada que chega numa thread do JS, e o ganho seria mover uma
        // pergunta que o sistema já faz uma vez na vida do app.
        //
        // O que sobra do "peça em contexto": só pergunta a quem TEM o canal ligado
        // — e a regra de o que é "ligado" continua sendo a do servidor
        // (canal_ativo em app.py), lida via tarefas.canal_sistema_ligado em vez de
        // reescrita aqui. Quem desligou o canal no app nunca vê este diálogo.
        //
        // O sistema mostra o diálogo uma vez só: depois de a pessoa responder,
        // `launch` não abre nada. Não há laço de pedido a cada abertura.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !Notificacoes.podeNotificar(this)) {
            thread {
                val ligado = Python.getInstance()
                    .getModule("tarefas")
                    .callAttr("canal_sistema_ligado", dirDados)
                    .toBoolean()
                if (ligado) runOnUiThread { pedirNotificacao.launch(Manifest.permission.POST_NOTIFICATIONS) }
            }
        }

        // Reinstala a agenda a cada abertura. Não é redundante: o Android apaga
        // todo o trabalho agendado quando o app é atualizado ou o aparelho é
        // reiniciado sem que o WorkManager consiga se restaurar, e abrir o app é o
        // único momento em que dá pra reparar isso sem um BroadcastReceiver de
        // BOOT_COMPLETED. Usa KEEP, então não atropela o que já está de pé.
        Agenda.agendarTodas(this)
    }

    // -----------------------------------------------------------------------
    // A tranca de abertura
    // -----------------------------------------------------------------------
    // Tudo abaixo é inerte quando `exigeDigital` é falso, que é o caso de quem
    // nunca ligou o interruptor — e de todo mundo hoje, já que ele nasce
    // desligado (ver biometria_ligada em app.py).
    //
    // O CICLO DE VIDA É O TRABALHO DE VERDADE, e a razão é que uma trava só na
    // abertura não tranca nada: o Android mantém a Activity viva, então ir pro
    // launcher e voltar reabre a tela já aberta, com o saldo à mostra.
    //
    // A divisão entre os três ganchos não é gosto:
    //   onPause  — sobe o véu. É o último momento ANTES de o Android tirar o
    //              retrato que vai pro multitarefas; subindo aqui, o retrato sai
    //              do véu e não do extrato. (É o que FLAG_SECURE faria, sem o
    //              preço de proibir print de tela no app inteiro.)
    //   onStop   — marca a hora de saída. Só aqui, porque onPause também dispara
    //              com o seletor de arquivo aberto por cima, e ali não se saiu do
    //              app.
    //   onResume — decide. Depois do véu já estar de pé, nunca antes.
    //
    // `pedindo` existe porque no Android 9 e 10 o próprio diálogo do sistema
    // pausa e retoma a Activity; sem o guarda, retomar chamaria pedirDigital()
    // por cima do diálogo que já está aberto. `desistiu` é o par disso: sem ele,
    // cancelar o diálogo nessas versões dispara onResume, que reabriria o
    // diálogo na hora — e a pessoa nunca conseguiria cancelar.

    override fun onResume() {
        super.onResume()
        if (!exigeDigital || pedindo) return
        if (destravado && !passouDaCarencia()) return mostrarVeu(false)
        if (desistiu) return mostrarVeu(true)   // espera o botão, não insiste
        destravado = false
        pedirDigital()
    }

    override fun onPause() {
        super.onPause()
        if (exigeDigital && !pedindo) mostrarVeu(true)
    }

    override fun onStop() {
        super.onStop()
        // Fora do `if`: o cookie da sessão precisa ser gravado com ou sem tranca
        // ligada — ver o comentário no onPageFinished.
        CookieManager.getInstance().flush()
        if (exigeDigital && !pedindo) {
            saiuEm = System.currentTimeMillis()
            desistiu = false        // voltar do zero pergunta de novo
        }
    }

    private fun passouDaCarencia() =
        saiuEm != 0L && System.currentTimeMillis() - saiuEm > CARENCIA_MS

    private fun pedirDigital() {
        if (pedindo) return
        pedindo = true
        desistiu = false
        mostrarVeu(true)
        Biometria.pedir(
            this,
            aoLiberar = {
                pedindo = false
                destravado = true
                mostrarVeu(false)
            },
            aoDesistir = { motivo ->
                pedindo = false
                desistiu = true
                veuAviso.text = motivo
                veuBotao.visibility = View.VISIBLE
            }
        )
    }

    private fun mostrarVeu(visivel: Boolean) {
        if (!exigeDigital) return
        veu.visibility = if (visivel) View.VISIBLE else View.GONE
        if (visivel && !desistiu) {
            veuAviso.setText(R.string.tranca_bloqueado)
            veuBotao.visibility = View.GONE
        }
    }

    /**
     * O véu — a tela de bloqueio, montada em código porque este app não tem
     * layout XML nenhum (o resto da interface é HTML dentro da WebView).
     *
     * Não é só estética: é o que o retrato do multitarefas captura, e é o que
     * engole o toque enquanto o diálogo está aberto. Sem `isClickable`, o dedo
     * atravessa e mexe na tela escondida embaixo — inclusive apagando coisa.
     */
    private fun criarVeu(): View {
        fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

        // Cores do tema Cofre (aurora-tokens.css): fundo, texto, texto secundário,
        // superfície e fio — o véu é a porta do app e tem que parecer o app.
        val fundo = Color.parseColor("#0e0f11")
        val texto = Color.parseColor("#eeece6")
        val selo = ImageView(this).apply {
            setImageResource(R.drawable.ic_cadeado)
            scaleType = ImageView.ScaleType.CENTER
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(Color.parseColor("#17181b"))
                setStroke(dp(1), Color.parseColor("#1fffffff"))
            }
            layoutParams = LinearLayout.LayoutParams(dp(56), dp(56)).apply { bottomMargin = dp(16) }
        }
        val titulo = TextView(this).apply {
            setText(R.string.app_name)
            setTextColor(texto)
            textSize = 24f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            gravity = Gravity.CENTER
        }
        veuAviso = TextView(this).apply {
            setText(R.string.tranca_bloqueado)
            setTextColor(Color.parseColor("#a19d94"))
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(18))
        }
        // Só aparece quando o diálogo é fechado sem autenticar. Sem ele, cancelar
        // deixa a pessoa olhando pra uma tela preta sem nenhuma saída — e sair e
        // voltar no app é uma saída que ninguém adivinha.
        veuBotao = Button(this).apply {
            setText(R.string.tranca_desbloquear)
            isAllCaps = false
            textSize = 15f
            setTextColor(fundo)
            stateListAnimator = null
            background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(texto)
            }
            setPadding(dp(28), dp(12), dp(28), dp(12))
            visibility = View.GONE
            setOnClickListener { pedirDigital() }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(fundo)
            isClickable = true
            setPadding(dp(32), 0, dp(32), 0)
            addView(selo)
            addView(titulo)
            addView(veuAviso)
            addView(veuBotao)
        }
    }

    /**
     * O que o JS enxerga como `window.CFNativo`. Três métodos, todos pequenos:
     * dois de notificação (um pergunta, o outro desenha) e um que só informa o que
     * este aparelho consegue fazer de biometria.
     *
     * `podeNotificar` existe pra tela poder dizer a verdade sobre ESTE aparelho —
     * sem ele a legenda teria que adivinhar, e "ligado mas silencioso" é o pior
     * desfecho possível. Devolver o status de `mostrar` como texto (em vez de
     * boolean) é o que deixa o toast explicar POR QUE não apareceu.
     */
    private inner class PonteNativa {
        @JavascriptInterface
        fun podeNotificar(): Boolean = Notificacoes.podeNotificar(applicationContext)

        @JavascriptInterface
        fun mostrar(titulo: String, corpo: String): String =
            Notificacoes.mostrar(applicationContext, titulo, corpo)

        /** "ok" | "sem-cadastro" | "sem-hardware" | "indisponivel" — ver
         *  Biometria.estado(). Fora do APK a chamada nem existe, e é assim que a
         *  tela sabe que está num navegador. */
        @JavascriptInterface
        fun biometriaEstado(): String = Biometria.estado(applicationContext)

        /** Atualização OTA (atualizacao.js → Atualizacao.kt). */
        @JavascriptInterface
        fun instalarAtualizacao(url: String): String = Atualizacao.instalar(this@MainActivity, url)

        /** Modo claro do app (Configurações → Aparência → Modo): pinta o fundo atrás
         *  das barras do sistema com o papel do tema e escurece os ícones delas. Sem
         *  isso, o app claro ficava entre duas faixas pretas. */
        @JavascriptInterface
        fun corDasBarras(claro: Boolean) {
            runOnUiThread {
                val cor = if (claro) Color.parseColor("#f6f4ef") else Color.BLACK
                (web.parent as? View)?.setBackgroundColor(cor)
                window.decorView.setBackgroundColor(cor)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = claro
                    isAppearanceLightNavigationBars = claro
                }
            }
        }
    }

    /**
     * Afasta o conteúdo das barras do sistema.
     *
     * MARGEM, e não padding. Foram duas tentativas antes desta: com
     * AppCompatActivity o despacho de insets nem chegava na WebView (a decoração
     * dele consome pra posicionar a action bar que este app não usa — por isso a
     * classe virou ComponentActivity); e mesmo depois de o valor chegar certo
     * (medido: topo=94px no S23 Ultra), `setPadding` na WebView não moveu um pixel
     * na tela. A WebView desenha o conteúdo web ignorando o próprio padding.
     * Margem num contêiner por fora ela não tem como ignorar: a view inteira fica
     * menor, e o conteúdo web vai junto.
     *
     * DUAS vias de leitura, também de propósito: `getRootWindowInsets` lê direto da
     * janela e cobre o primeiro desenho, sem depender de despacho; o listener fica
     * pra girar a tela e abrir o teclado.
     */
    private fun aplicarRecuoDasBarras() {
        fun aplicar(insets: WindowInsetsCompat?) {
            val b = insets?.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            ) ?: return
            Log.i("CF.Insets", "topo=${b.top} baixo=${b.bottom} esq=${b.left} dir=${b.right}")
            val lp = web.layoutParams as? FrameLayout.LayoutParams ?: return
            if (lp.topMargin == b.top && lp.bottomMargin == b.bottom &&
                lp.leftMargin == b.left && lp.rightMargin == b.right
            ) return                       // já está certo — evita laço de layout
            lp.setMargins(b.left, b.top, b.right, b.bottom)
            web.layoutParams = lp
        }
        ViewCompat.setOnApplyWindowInsetsListener(web) { _, insets ->
            aplicar(insets)
            WindowInsetsCompat.CONSUMED
        }
        web.doOnLayout { aplicar(ViewCompat.getRootWindowInsets(it)) }
    }

    private fun nomeDoArquivo(contentDisposition: String?, url: String): String {
        val doCabecalho = contentDisposition
            ?.substringAfter("filename=", "")
            ?.trim('"', ' ')
            ?.takeIf { it.isNotEmpty() }
        return doCabecalho ?: url.substringAfterLast('/').ifEmpty { "download" }
    }

    /** Busca com o cookie da sessão e grava em Downloads via MediaStore. */
    private fun baixar(url: String, cookie: String?, nome: String, mimeType: String?) {
        try {
            val con = (URL(url).openConnection() as HttpURLConnection).apply {
                cookie?.let { setRequestProperty("Cookie", it) }
            }
            val destino = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val valores = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, nome)
                    mimeType?.let { put(MediaStore.Downloads.MIME_TYPE, it) }
                }
                contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, valores)
            } else null

            if (destino != null) {
                con.inputStream.use { entrada ->
                    contentResolver.openOutputStream(destino)!!.use { entrada.copyTo(it) }
                }
            } else {
                // Android 9 e abaixo: MediaStore.Downloads não existe. Cai no
                // armazenamento privado — o arquivo fica acessível pelo "Compartilhar"
                // do app, não pelo gerenciador de arquivos.
                val arquivo = File(getExternalFilesDir(null), nome)
                con.inputStream.use { entrada -> arquivo.outputStream().use { entrada.copyTo(it) } }
            }
            runOnUiThread { Toast.makeText(this, "Salvo: $nome", Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            runOnUiThread {
                Toast.makeText(this, "Falha ao baixar: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
    }
}
