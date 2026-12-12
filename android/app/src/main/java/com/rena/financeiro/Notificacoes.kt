package com.rena.financeiro

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * A notificação do sistema — um dos dois canais que Configurações → Notificações
 * liga e desliga (o outro é o Telegram, que sai do servidor).
 *
 * Por que existe código nativo pra isso: a WebView do Android **não implementa a
 * Notification API**. O caminho web (`js/notificacoes-sistema.js`) funciona no
 * navegador e no PWA, mas dentro do APK ele nem chega a rodar — `Notification`
 * não existe no `window` de lá. Sem este arquivo, o interruptor "Neste aparelho"
 * seria um botão que não faz nada justamente no aparelho onde o app mais vive.
 *
 * O que este arquivo NÃO faz é decidir o que avisar. O texto vem pronto de
 * `/api/notificacoes/sistema/pendentes` (ver `tarefas.notificacao_do_sistema`),
 * pela mesma razão das outras tarefas agendadas: a regra de "o que está vencendo"
 * mora num lugar só, e o Android que a reimplementasse seria a cópia que fica
 * pra trás.
 */
object Notificacoes {

    /** Um canal só. O usuário já escolhe ligar/desligar dentro do app; oferecer
     *  um segundo interruptor nas configurações do Android, com outro nome e
     *  outro estado, seria duas verdades sobre a mesma coisa. */
    private const val CANAL = "cf-vencimentos"
    /** ID fixo: o aviso de hoje SUBSTITUI o de ontem em vez de empilhar. É a
     *  mesma decisão do `tag` no lado web — a lista de contas vencendo é um
     *  estado, não um fluxo de eventos. */
    private const val ID_NOTIFICACAO = 1001
    private const val TAG = "CF.Notificacao"

    /** Idempotente — criar um canal que já existe não faz nada, e é assim que a
     *  API foi desenhada pra ser usada (chame antes de notificar, sempre). */
    fun garantirCanal(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val canal = NotificationChannel(
            CANAL,
            "Vencimentos",
            NotificationManager.IMPORTANCE_DEFAULT   // aparece na barra, sem som de alarme
        ).apply {
            description = "Contas e investimentos vencendo nos próximos dias."
        }
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(canal)
    }

    fun podeNotificar(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    /** Recebe o JSON de `tarefas.notificacao_do_sistema` (string vazia = nada a
     *  avisar). Devolve o que aconteceu, em texto, pro log do worker. */
    fun mostrarDeJson(ctx: Context, json: String): String {
        if (json.isBlank()) return "nada a avisar"
        return try {
            val o = JSONObject(json)
            mostrar(ctx, o.getString("titulo"), o.getString("corpo"))
        } catch (e: Exception) {
            Log.e(TAG, "payload inesperado: $json", e)
            "payload inválido"
        }
    }

    fun mostrar(ctx: Context, titulo: String, corpo: String): String {
        // Sem a permissão, `notify` é ignorado em silêncio pelo sistema — o que
        // vira "não chegou nada e ninguém sabe por quê". Checar antes é o que
        // deixa o motivo no log.
        if (!podeNotificar(ctx)) return "sem permissão de notificação"
        garantirCanal(ctx)

        // Toque na notificação abre o app. FLAG_IMMUTABLE é obrigatório do
        // Android 12 em diante; sem ele o app quebra ao criar o PendingIntent.
        val abrir = PendingIntent.getActivity(
            ctx, 0,
            Intent(ctx, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val aviso = NotificationCompat.Builder(ctx, CANAL)
            .setSmallIcon(R.drawable.ic_notificacao)
            .setContentTitle(titulo)
            .setContentText(corpo.lineSequence().first())
            // O corpo tem uma linha por conta; sem BigTextStyle o Android mostra
            // só a primeira e o resto vira "…", que é justamente a informação.
            .setStyle(NotificationCompat.BigTextStyle().bigText(corpo))
            .setContentIntent(abrir)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .build()

        return try {
            NotificationManagerCompat.from(ctx).notify(ID_NOTIFICACAO, aviso)
            "avisado"
        } catch (e: SecurityException) {
            // Corrida entre a checagem acima e o usuário revogando a permissão.
            Log.w(TAG, "permissão revogada no meio do caminho", e)
            "sem permissão de notificação"
        }
    }
}
