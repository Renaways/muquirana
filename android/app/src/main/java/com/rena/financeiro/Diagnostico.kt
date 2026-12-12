package com.rena.financeiro

import android.util.Log
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Crash NATIVO (Kotlin/Java) escrito no mesmo `app.log` que o Flask usa.
 *
 * Por que precisa existir: quando o processo morre por exceção não tratada, o
 * `@app.errorhandler(Exception)` do app.py não vê nada — ele só cobre exceção
 * dentro de uma rota. O app fecha, e o único rastro fica no `adb logcat`, que
 * some no próximo boot e exige um cabo. Pra quem usa o APK longe de quem o
 * escreveu, "o app fechou sozinho" não deixava absolutamente nada pra trás.
 *
 * Vai no MESMO arquivo, e não num `crash.log` separado, por uma razão prática: o
 * botão "Baixar diagnóstico" lê um arquivo só. Dois arquivos significaria ou dois
 * botões ou uma junção — e o crash é justamente o que a pessoa mais precisa
 * mandar.
 *
 * Escrever com `appendText` enquanto o RotatingFileHandler do Python tem o mesmo
 * arquivo aberto é seguro o bastante aqui: os dois só acrescentam, cada escrita é
 * uma chamada só, e o pior caso é uma linha sair fora de ordem num arquivo que já
 * está registrando o fim do processo.
 */
object Diagnostico {

    private const val TAG = "CF.Diagnostico"

    /**
     * Chame o MAIS CEDO possível no onCreate — antes de subir o Python. Uma falha
     * na inicialização do Chaquopy é exatamente o tipo de crash que ninguém
     * consegue investigar depois, e instalar o handler só no fim deixaria de fora
     * a janela em que ele é mais útil.
     */
    fun instalar(dirDados: String) {
        val anterior = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, erro ->
            try {
                val carimbo = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
                val pilha = StringWriter().also { erro.printStackTrace(PrintWriter(it)) }
                // Mesmo formato do logging do Python ("%(asctime)s %(levelname)s
                // %(message)s"), pra que as linhas se misturem em ordem legível em
                // vez de o arquivo virar dois formatos empilhados.
                File(dirDados, "app.log").appendText(
                    "$carimbo ERROR NATIVO crash em ${thread.name}: $erro\n$pilha\n"
                )
            } catch (e: Throwable) {
                // Falhar ao registrar o crash não pode virar um segundo crash.
                Log.e(TAG, "não consegui gravar o crash", e)
            } finally {
                // Devolver pro handler do Android é OBRIGATÓRIO: é ele que encerra
                // o processo. Sem esta linha o app não morre — fica congelado na
                // tela, que é pior que fechar, e o "Fechando o app" do sistema nem
                // aparece.
                anterior?.uncaughtException(thread, erro)
            }
        }
    }
}
