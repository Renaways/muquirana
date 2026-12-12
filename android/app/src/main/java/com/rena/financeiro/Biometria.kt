package com.rena.financeiro

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * A tranca de abertura do app — Configurações → Conta → "Pedir digital ao abrir".
 *
 * O QUE ELA NÃO É: um segundo login. Ela não fala com o Flask, não cria nem
 * derruba sessão, e não sabe a senha. Quem autentica continua sendo usuário/senha
 * em /login, e a sessão continua valendo SESSAO_DIAS. Isto aqui só decide se o
 * conteúdo já carregado aparece na tela — o buraco que a sessão de 7 dias deixa
 * aberto é justamente esse: quem pega o celular destravado abre o app e lê tudo,
 * sem nunca ver uma tela de senha.
 *
 * Consequência que vale escrever: desligar a tranca não desloga ninguém, e
 * ligá-la não protege o banco contra nada que não seja um dedo alheio NESTE
 * aparelho. `data/financeiro.db` continua sendo um arquivo em filesDir.
 */
object Biometria {

    const val OK = "ok"
    /** Aparelho tem o hardware mas não há digital NEM PIN/padrão cadastrado. */
    const val SEM_CADASTRO = "sem-cadastro"
    const val SEM_HARDWARE = "sem-hardware"
    /** Sensor ocupado, atualização de segurança pendente, ou estado que a
     *  biblioteca não sabe classificar. Temporário na maioria das vezes. */
    const val INDISPONIVEL = "indisponivel"

    private const val TAG = "CF.Biometria"

    /**
     * DEVICE_CREDENTIAL (o PIN/padrão do aparelho) entra junto, e não é conforto:
     * sem ele existe o estado "dedo molhado / sensor sujo / digital apagada nos
     * ajustes" e a pessoa fica trancada do lado de fora do próprio histórico
     * financeiro, sem nenhum caminho de volta dentro do app.
     *
     * O desvio por versão é obrigatório, não defensivo: a combinação
     * BIOMETRIC_STRONG|DEVICE_CREDENTIAL é RECUSADA no Android 9 e 10 (API 28-29)
     * — a própria androidx.biometric estoura ao construir o PromptInfo. Abaixo do
     * 11 a combinação que passa em todas as versões é a com BIOMETRIC_WEAK.
     *
     * Trocar STRONG por WEAK ali embaixo não afrouxa nada que importe aqui:
     * STRONG só muda de figura quando a digital destranca uma CHAVE do Keystore,
     * e esta tranca não guarda chave nenhuma — ela só levanta um véu.
     */
    fun autenticadores(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL
        else BIOMETRIC_WEAK or DEVICE_CREDENTIAL

    /**
     * O que ESTE aparelho consegue fazer — em texto, pelo mesmo motivo de
     * `Notificacoes.mostrar` devolver o status assim: quem lê é a legenda de
     * Configurações, e "ligado mas não funciona" é o pior desfecho possível.
     *
     * O interruptor é preferência da CONTA (vale em qualquer aparelho, e é por
     * isso que ele mora em `config` e não aqui); o que este método responde é a
     * verdade do APARELHO. As duas coisas divergem, e é normal que divirjam.
     */
    fun estado(ctx: Context): String =
        when (BiometricManager.from(ctx).canAuthenticate(autenticadores())) {
            BiometricManager.BIOMETRIC_SUCCESS -> OK
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> SEM_CADASTRO
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> SEM_HARDWARE
            else -> INDISPONIVEL
        }

    /**
     * Mostra o diálogo do sistema. `aoLiberar` só é chamado com autenticação
     * concluída; `aoDesistir` recebe o motivo já em português, pronto pra tela.
     *
     * Nada de `setNegativeButtonText`: com DEVICE_CREDENTIAL ligado a própria
     * biblioteca proíbe (o botão de baixo passa a ser "usar PIN"), e chamar os
     * dois juntos derruba o app na hora de montar o PromptInfo.
     */
    fun pedir(activity: FragmentActivity, aoLiberar: () -> Unit, aoDesistir: (String) -> Unit) {
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult) {
                    aoLiberar()
                }

                // Erro = o diálogo FECHOU sem autenticar (cancelou, excedeu as
                // tentativas, sensor indisponível). Diferente de
                // onAuthenticationFailed, que é "esse dedo não é o seu" com o
                // diálogo ainda aberto pra tentar de novo — ali não há nada a
                // fazer, o próprio sistema já avisa dentro do diálogo.
                override fun onAuthenticationError(codigo: Int, msg: CharSequence) {
                    Log.i(TAG, "não autenticou: $codigo $msg")
                    aoDesistir(
                        when (codigo) {
                            BiometricPrompt.ERROR_LOCKOUT,
                            BiometricPrompt.ERROR_LOCKOUT_PERMANENT ->
                                "Muitas tentativas. Use o PIN do aparelho."
                            BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
                            BiometricPrompt.ERROR_HW_NOT_PRESENT,
                            BiometricPrompt.ERROR_HW_UNAVAILABLE ->
                                "A digital não está disponível neste aparelho agora."
                            else -> "Toque para desbloquear."
                        }
                    )
                }
            }
        )

        // O try existe por uma razão só, e ela é séria: se `authenticate` estourar,
        // quem chamou fica com `pedindo = true` pra sempre e a pessoa trancada
        // atrás de um véu preto sem botão — do lado de fora do próprio histórico
        // financeiro. Nenhum recurso vale esse desfecho, então falha aqui vira
        // "desistiu", que acende o botão de tentar de novo.
        //
        // Não é hipotético: `setAllowedAuthenticators` RECUSA combinação
        // inválida estourando na hora (ver autenticadores()). A combinação atual
        // passa em todas as versões — mas é isso que uma rede de segurança é,
        // proteção pra quando a próxima mão editar aquela função.
        try {
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Muquirana")
                .setSubtitle("Use a digital para abrir")
                .setAllowedAuthenticators(autenticadores())
                .build()

            prompt.authenticate(info)
        } catch (e: Exception) {
            Log.e(TAG, "não consegui abrir o diálogo", e)
            aoDesistir("Não consegui abrir a digital. Toque para tentar de novo.")
        }
    }
}
