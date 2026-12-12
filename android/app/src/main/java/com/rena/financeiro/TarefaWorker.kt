package com.rena.financeiro

import android.content.Context
import android.util.Log
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File

/**
 * Executa uma das quatro tarefas agendadas (ver [Agenda]). Todo o trabalho é
 * Python — este arquivo só acorda o interpretador e repassa o nome da tarefa.
 *
 * Roda com o app fechado, então não pode contar com nada que o [MainActivity]
 * tenha feito: inicia o Python por conta própria (`Python.isStarted()` cobre o
 * caso de a Activity já ter iniciado) e monta o caminho de dados do mesmo jeito
 * que ela monta.
 */
class TarefaWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {

    override fun doWork(): Result {
        val tarefa = inputData.getString(CHAVE_TAREFA) ?: return Result.failure()
        return try {
            if (!Python.isStarted()) Python.start(AndroidPlatform(applicationContext))
            val dirDados = File(applicationContext.filesDir, "dados")
                .apply { mkdirs() }.absolutePath

            val tarefas = Python.getInstance().getModule("tarefas")
            val status = if (tarefa == Agenda.TAREFA_SISTEMA) {
                // A única tarefa cujo retorno o Kotlin INTERPRETA em vez de só
                // registrar: aqui vem o texto pronto da notificação (ou vazio),
                // porque mostrar na barra do sistema é a parte que Python não
                // alcança. Entrada separada de `rodar` justamente pra essa
                // diferença ficar visível dos dois lados — ver tarefas.py.
                val payload = tarefas.callAttr("notificacao_do_sistema", dirDados).toString()
                "sistema: " + Notificacoes.mostrarDeJson(applicationContext, payload)
            } else {
                tarefas.callAttr("rodar", tarefa, dirDados).toString()
            }

            // O Python devolve texto de status, não sucesso/erro — "Telegram não
            // configurado" e "hoje não é dia de resumo" são resultados NORMAIS e
            // chegam aqui como sucesso. Falha de verdade vira exceção lá e cai no
            // catch. Sem essa distinção, quem pulou a etapa do Telegram no primeiro
            // uso teria três tentativas com backoff todo santo dia, de graça.
            Log.i(TAG, "$tarefa: $status")
            Result.success()
        } catch (e: Exception) {
            Log.e(TAG, "$tarefa falhou (tentativa ${runAttemptCount + 1})", e)
            // Rede instável às 8h da manhã é o caso comum. Duas tentativas com o
            // backoff padrão e depois desiste — amanhã tem outra, e insistir mais
            // que isso só gasta bateria pra repetir o mesmo erro.
            if (runAttemptCount < 2) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val CHAVE_TAREFA = "tarefa"
        private const val TAG = "CF.Tarefa"
    }
}
