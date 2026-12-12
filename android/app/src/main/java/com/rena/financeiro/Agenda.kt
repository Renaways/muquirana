package com.rena.financeiro

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.util.Calendar
import java.util.concurrent.TimeUnit

/**
 * O que no servidor são os quatro arquivos .timer da pasta `deploy`.
 *
 * As horas são as mesmas de lá, e as tarefas também não decidem nada aqui: elas
 * disparam todo dia e é a ROTA que resolve se há o que mandar. Ver o comentário
 * no topo de `tarefas.py` — é a decisão que impede o Android de virar uma segunda
 * implementação do calendário.
 */
object Agenda {

    data class Tarefa(
        val nome: String,
        val hora: Int,
        val minuto: Int,
        /** Falar com o Telegram exige rede; copiar o banco, não. */
        val precisaRede: Boolean,
    )

    /** A notificação do sistema. Tarefa PRÓPRIA, e não um apêndice de
     *  "vencimentos", porque os dois canais são independentes por definição (ver
     *  CANAIS_NOTIFICACAO em app.py): pendurada na outra, uma falha de rede ao
     *  falar com o Telegram derrubaria junto o aviso que nem sai do aparelho — e
     *  com `Result.retry()`, calaria o dia inteiro. Por isso também não pede
     *  rede: o dado já está no banco local. */
    const val TAREFA_SISTEMA = "sistema"

    val TAREFAS = listOf(
        Tarefa("vencimentos", 8, 0, precisaRede = true),
        Tarefa(TAREFA_SISTEMA, 8, 0, precisaRede = false),
        Tarefa("resumo_quinzenal", 8, 5, precisaRede = true),
        Tarefa("resumo_mensal", 20, 0, precisaRede = true),
        Tarefa("backup", 3, 0, precisaRede = false),
    )

    /**
     * Chamado toda vez que o app abre. `KEEP` e não `REPLACE`: replace zeraria o
     * atraso inicial a cada abertura, e quem abre o app todo dia às 21h nunca
     * chegaria nas 8h da manhã seguinte — o alerta simplesmente não aconteceria,
     * sem erro nenhum pra explicar por quê.
     */
    fun agendarTodas(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        for (t in TAREFAS) {
            val pedido = PeriodicWorkRequestBuilder<TarefaWorker>(1, TimeUnit.DAYS)
                .setInitialDelay(msAte(t.hora, t.minuto), TimeUnit.MILLISECONDS)
                .setInputData(workDataOf(TarefaWorker.CHAVE_TAREFA to t.nome))
                .apply {
                    if (t.precisaRede) {
                        setConstraints(
                            Constraints.Builder()
                                .setRequiredNetworkType(NetworkType.CONNECTED)
                                .build()
                        )
                    }
                }
                .build()
            wm.enqueueUniquePeriodicWork(
                "cf-${t.nome}", ExistingPeriodicWorkPolicy.KEEP, pedido
            )
        }
    }

    /** Milissegundos até a próxima ocorrência de hora:minuto (hoje ou amanhã). */
    private fun msAte(hora: Int, minuto: Int): Long {
        val agora = Calendar.getInstance()
        val alvo = (agora.clone() as Calendar).apply {
            set(Calendar.HOUR_OF_DAY, hora)
            set(Calendar.MINUTE, minuto)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            if (timeInMillis <= agora.timeInMillis) add(Calendar.DAY_OF_MONTH, 1)
        }
        return alvo.timeInMillis - agora.timeInMillis
    }
}

/*
 * ---------------------------------------------------------------------------
 * Por que PeriodicWork, e não um OneTimeWork que se reagenda
 * ---------------------------------------------------------------------------
 * O padrão "OneTimeWork que no fim agenda o de amanhã" segura melhor a HORA do
 * dia — PeriodicWork promete "uma vez por período", não "às 8h", e o horário
 * escorrega ao longo das semanas conforme o Android agrupa despertares.
 *
 * Mas esse padrão tem uma armadilha aqui: reagendar de dentro do próprio worker
 * usa `enqueueUniqueWork(REPLACE)` com o MESMO nome único do trabalho que está
 * rodando naquele instante, e REPLACE cancela o trabalho existente — que é ele
 * mesmo. Dá pra contornar, mas o contorno é sutil, depende de ordem de
 * acontecimentos dentro do WorkManager, e eu não tenho como testar isso aqui.
 *
 * A troca honesta: aceitar que "8h" no celular quer dizer "de manhã, quando o
 * aparelho deixar". Pra um aviso de conta vencendo isso não muda nada — o que
 * importa é chegar no dia, não no minuto. O Doze do Android já ia adiar de
 * qualquer forma com a tela apagada.
 *
 * Uma diferença a favor do celular, aliás: a restrição de rede faz o aviso ESPERAR
 * conexão em vez de falhar. No servidor, o `curl` das 8h com a internet fora
 * simplesmente errava e o alerta daquele dia se perdia.
 */
