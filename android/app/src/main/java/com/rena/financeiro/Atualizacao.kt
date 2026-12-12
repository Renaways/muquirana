package com.rena.financeiro

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Atualização OTA: baixa o .apk do último release do GitHub (a URL vem de
 * /api/atualizacao, ver app.py) e entrega ao instalador do Android.
 *
 * Os dados sobrevivem porque é uma atualização por cima, não reinstalação — o que
 * EXIGE o APK novo assinado com a mesma chave do instalado (ver PUBLICAR.md).
 * Com chave diferente o Android recusa ("conflito com pacote existente") e nada
 * é perdido: o app velho continua lá.
 */
object Atualizacao {
    /** "ok" | "permissao" | motivo da recusa. O download roda numa thread. */
    fun instalar(activity: Activity, url: String): String {
        // Só release do GitHub: a ponte é chamável por JS, e isto instala código.
        if (!url.startsWith("https://github.com/")) return "endereço não permitido"

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            activity.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
            )
            return "permissao"
        }

        thread {
            try {
                val dir = File(activity.cacheDir, "atualizacao").apply { mkdirs() }
                val apk = File(dir, "atualizacao.apk")
                // github.com redireciona pra objects.githubusercontent.com (https→https,
                // que o HttpURLConnection segue sozinho).
                val con = URL(url).openConnection() as HttpURLConnection
                con.connectTimeout = 15000
                con.readTimeout = 60000
                if (con.responseCode != 200) throw RuntimeException("HTTP ${con.responseCode}")
                con.inputStream.use { entrada -> apk.outputStream().use { entrada.copyTo(it) } }

                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.arquivos", apk)
                val abrir = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.runOnUiThread { activity.startActivity(abrir) }
            } catch (e: Exception) {
                activity.runOnUiThread {
                    Toast.makeText(activity, "Falha ao baixar a atualização: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
        return "ok"
    }
}
