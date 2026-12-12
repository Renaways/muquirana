# Manual do Muquirana

Guia pra quem vai instalar e usar o app no Android.

---

## 1. Antes de tudo: backup

O app **não tem nuvem**. Tudo fica num arquivo dentro do celular. O app faz cópias automáticas toda madrugada, mas elas também ficam no celular e somem junto com ele.

**Se o celular for perdido, roubado, trocado ou formatado, ou se o app for desinstalado, os dados se perdem sem volta.**

Pra se proteger:

1. Abra **Configurações**. O aviso de backup fica no topo.
2. Toque em **Baixar backup agora**. O arquivo `financeiro-backup-AAAAMMDD-HHMMSS.db` vai pra pasta **Downloads**.
3. Mande esse arquivo pra fora do celular: Google Drive, e-mail pra você mesmo ou computador.
4. Repita pelo menos uma vez por mês. O aviso fica **vermelho** quando faz mais de 30 dias.

**Pra voltar o backup** num celular novo: instale o app, crie um usuário e, na primeira etapa do Primeiro uso ("Seus dados"), escolha o arquivo. Se o app já estiver em uso, vá em **Configurações → Backup → Restaurar de um arquivo**, que pede a sua senha.

---

## 2. Instalar

1. Baixe o arquivo `.apk` da página de versões do projeto no GitHub (**Releases**).
2. Toque no arquivo baixado. Na primeira vez, o Android avisa que o navegador ou o gerenciador de arquivos não pode instalar apps. Toque em **Configurações**, ligue **Permitir desta fonte** e volte.
3. Toque em **Instalar**. O Google Play Protect pode avisar que o app é desconhecido, porque ele não vem da Play Store. Toque em **Mais detalhes → Instalar assim mesmo**.

Requisitos: Android 7 ou mais novo, celular 64-bit (qualquer aparelho dos últimos anos).

## 3. Atualizar

Quando sai uma versão nova, aparece uma faixa no topo do app: **"Nova versão X"**.

- **Atualizar** baixa e abre o instalador do Android. Na primeira vez ele pede pra permitir que o *Muquirana* instale apps: permita e toque em **Atualizar** de novo.
- **Depois** esconde o aviso até sair uma versão mais nova que essa.

Seus dados continuam todos lá depois de atualizar. Também dá pra procurar na mão em **Configurações → Atualizações**, ou desligar a busca automática ali.

> Se o Android disser **"App não instalado"** ou **"conflito com pacote existente"**, o APK novo foi assinado com outra chave. Seus dados continuam no app antigo. Avise quem te mandou o app **antes** de desinstalar qualquer coisa.

---

## 4. Primeiro uso

Ao abrir pela primeira vez você cria um **usuário e senha**. Eles só existem neste celular e não são uma conta online. Depois vem um passo a passo curto, em que **toda etapa pode ser pulada** e refeita depois em Configurações:

| Etapa | Pra que serve |
|---|---|
| Seus dados | Restaurar um backup, se você já tiver um |
| Trancar o app | Pedir digital ou PIN toda vez que abrir |
| Aparência | Tema (Cofre ou Vidro), claro/escuro e cor |
| CDI e IPCA | Busca as taxas no Banco Central, usadas pra calcular o rendimento dos investimentos |
| Cotações | Token gratuito da [brapi.dev](https://brapi.dev) pra atualizar preço de ações e FIIs |
| Alertas | Bot do Telegram pra receber aviso de conta vencendo |
| Assistente | Chave da [OpenRouter](https://openrouter.ai) pra conversar com o app pelo Telegram |

**Esqueceu a senha?** Não tem recuperação online: ela só existe no celular. Mantenha um backup em dia. Se esquecer só o **PIN**, toque em "Esqueci o PIN" e entre com a senha.

---

## 5. As telas

A barra de baixo tem **Hoje**, **Movimentos**, **Lançar**, **Patrimônio** e **Mais**.

- **Hoje:** o resumo do mês: quanto entrou, quanto saiu, o que vence nos próximos dias (dá pra marcar como pago ali mesmo) e pra onde foi o dinheiro.
- **Movimentos:** tudo do mês numa lista só.
- **Lançar:** registrar entrada, saída, pagamento, assinatura ou investimento, ou importar uma fatura.
- **Patrimônio:** investimentos, agrupados por tipo ou por instituição.
- **Mais:**
  - **Entradas:** salário, recebimentos, reembolsos.
  - **Pagamentos:** boletos e contas. "Todo mês" se repete sozinho; "só este mês" é avulso.
  - **Cartão:** a fatura do mês. Pelo menu **…** dá pra importar o PDF ou CSV da fatura (Nubank e Inter testados; outros bancos podem não ser lidos).
  - **Assinaturas:** streaming, apps, academia… com calendário e cancelamento.
  - **Inventário:** o que você tem em casa. Anexe a nota fiscal (XML ou PDF) e o app preenche nome, valor e garantia sozinho, além de avisar quando a garantia estiver acabando.
  - **Câmbio:** cotação e conversor.
  - **Simuladores:** projeção de patrimônio e "vale a pena comprar no Paraguai?".
  - **Configurações.**

**Ícones do topo de toda tela:** 🔍 busca em todo o histórico, 🔔 o que está vencendo, 👁 esconde os valores (útil em público). Segurando o dedo num valor escondido, ele aparece enquanto o dedo estiver lá.

### Investimentos em 30 segundos

- Cadastre o ativo uma vez: tipo, taxa (ex.: 110% do CDI), data de aplicação e vencimento.
- **Aporte** e **Resgate** registram dinheiro entrando e saindo. Use esses botões em vez de editar o saldo, senão o app confunde o movimento com rendimento.
- **Saldo** é pra informar o saldo que a corretora mostra hoje. A diferença vira o rendimento do mês.
- O app projeta o rendimento dos meses em aberto e calcula o IR pela tabela regressiva. LCI e LCA são isentas.

### Tenho MEI

Em **Configurações → Empresa → Tenho CNPJ** aparece a chave **PF | PJ** no topo. O PJ é um conjunto de dados separado: faturamento (notas fiscais), despesas, DAS, DASN-SIMEI e retirada de salário pra PF. Faça backup do PJ também, porque é **outro arquivo** (Configurações → Empresa).

---

## 6. Integrações opcionais

Nenhuma é necessária. Todas usam **a sua própria chave**, e você pode apagá-la a qualquer momento pra desligar.

### Telegram (alertas)
1. No Telegram, converse com **@BotFather**, mande `/newbot` e siga os passos. Ele te dá um **token**.
2. Converse com **@userinfobot** pra descobrir o seu **Chat ID**.
3. Mande qualquer mensagem pro bot que você criou, senão ele não pode te escrever.
4. Cole os dois em **Configurações → Telegram** e toque em **Enviar alerta de teste**.

⚠️ As mensagens (descrição, valor e vencimento das contas) passam pelos servidores do Telegram.

### Assistente (OpenRouter)
Precisa do Telegram configurado. Crie uma chave em openrouter.ai, cole em **Configurações → Assistente** e converse com seu bot: "quanto gastei esse mês?", "marca a internet como paga".

⚠️ As perguntas e os dados usados na resposta são enviados à OpenRouter e ao provedor do modelo de IA.

### Cotações (brapi.dev)
Crie uma conta gratuita em brapi.dev, copie o token do painel e cole em **Configurações → Cotações**.

---

## 7. Segurança

- **PIN ou digital ao abrir:** Configurações → Conta.
- O login vale 7 dias, depois pede a senha de novo.
- Mantenha o **bloqueio de tela do celular** ligado: o arquivo de dados não é criptografado pelo próprio app.

## 8. Deu problema?

1. Vá em **Configurações → Diagnóstico → Baixar diagnóstico**. O arquivo **não** contém valores, descrições nem senhas.
2. Mande pra quem te passou o app ou abra uma *issue* no GitHub contando o que você fez e o que aconteceu.

## 9. Desinstalar

Desinstalar **apaga todos os dados** do celular de forma definitiva. Baixe um backup antes se quiser guardar alguma coisa.
