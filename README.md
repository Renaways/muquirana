# Muquirana

*A planilha de gastos, só que pão-dura e no bolso.*

Controle financeiro pessoal em português, feito pro Brasil, pra substituir a planilha de gastos. Roda **inteiro no seu celular**. Não tem servidor, conta online, anúncio nem rastreador: seus dados nunca saem do aparelho, a não ser que você ligue alguma integração.

> O Muquirana só **registra e organiza** o que você anota ou importa. Ele não movimenta dinheiro, não acessa sua conta bancária e não dá recomendação de investimento.

> ⚠️ **Seus dados existem só no aparelho.** Se o celular for perdido, trocado ou formatado, ou se o app for desinstalado, tudo se perde. Faça backup em **Configurações → Backup** e guarde o arquivo fora do celular.

## O que ele faz

- **Mês a mês:** entradas, pagamentos (contas fixas e avulsas), cartão de crédito e assinaturas, com saldo do mês e do ano.
- **Fatura do cartão:** importação do PDF ou CSV da fatura (Nubank e Inter conferidos), parcelas, estornos e detecção de duplicatas.
- **Assinaturas:** catálogo do ano, calendário de cobranças, histórico de preço e cancelamento.
- **Investimentos:** renda fixa (CDI, IPCA+, prefixado), fundos e renda variável:
  - rendimento mensal projetado e medido;
  - IR pela tabela regressiva, aporte a aporte;
  - LCI/LCA com equivalente em CDB;
  - preço médio, DY, apuração de DARF e cotações pela brapi.dev.
- **Inventário:** itens de casa com nota fiscal (lê XML e PDF de NF-e), garantia, seguro e foto.
- **Câmbio** e **simuladores**, incluindo compra no Paraguai com cota, free shop e impostos.
- **MEI/CNPJ (opcional):** notas fiscais, DAS, DASN-SIMEI, faturamento e retirada pra PF, num banco separado.
- **Busca global** por todo o histórico.
- **Avisos de vencimento:** sino no app, notificação do Android e, se quiser, Telegram.
- **Assistente (opcional):** perguntas em português pelo Telegram, via OpenRouter.
- **Segurança:** senha, PIN e digital ao abrir, e privacidade que esconde os valores.
- **Modo demonstração** com dados inventados, pra mostrar o app sem abrir os seus.
- **Atualização dentro do app:** quando sai uma versão nova, o app avisa e se atualiza sem perder dados.

## Instalar (Android)

1. Baixe o `.apk` da [última versão](../../releases/latest).
2. Abra o arquivo no celular. O Android vai pedir pra **permitir instalar apps desta fonte**: permita.
3. Abra o app, crie seu usuário e senha e siga o **Primeiro uso**. Todas as etapas podem ser puladas.

Requer Android 7.0 ou superior em aparelho 64-bit (arm64), que cobre praticamente todo celular dos últimos anos. Ainda não há versão pra iPhone; a versão desktop vem depois.

O passo a passo completo, com cada tela e cada integração, está no **[Manual](MANUAL.md)**.

## Privacidade

Leia a **[Política de Privacidade](PRIVACIDADE.md)** (LGPD). Em resumo: tudo fica no aparelho, e as integrações opcionais (Telegram, OpenRouter, brapi) só enviam dados se você colar a sua própria chave.

## Encontrou um problema?

Abra uma [issue](../../issues) contando o que aconteceu. Se puder, anexe o arquivo de **Configurações → Diagnóstico → Baixar diagnóstico**. Ele não contém valores, descrições nem senhas.

---

## Para desenvolvedores

Backend em Flask (`app.py`, arquivo único) + SQLite, sem ORM. O frontend é JavaScript puro em módulos ES (`static/js/`) e CSS sem build: sem npm e sem CDN, por isso funciona offline. No Android, o mesmo `app.py` roda dentro do APK via [Chaquopy](https://chaquo.com/chaquopy/), servindo `127.0.0.1` pra uma WebView.

### Rodar no computador

```bash
pip3 install -r requirements.txt
python3 app.py
```

Abre em http://localhost:5002. O banco é criado em `data/financeiro.db` (fora do git).

### Testes

```bash
python3 -m pip install pytest
python3 -m pytest tests -q
```

Cada teste usa um SQLite temporário próprio e nunca toca em `data/`.

### Banco de demonstração

```bash
python3 criar_db_demo.py
```

Gera `data/financeiro-demo.db` com dois anos de dados inventados. No app, o mesmo recurso fica em Configurações → Demonstração.

### Gerar o APK

Precisa do Android Studio (JDK + SDK) e de Python 3.12 instalado. Detalhes em [`android/README.md`](android/README.md). Para publicar uma versão nova com atualização automática, siga o [PUBLICAR.md](PUBLICAR.md).

```bash
cd android
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleRelease
```

### Estrutura

```
app.py              servidor Flask: rotas, regras e cálculos
static/js/          frontend (views/ = uma tela por arquivo)
static/css/         temas e layout
templates/          casca HTML e login
tests/              pytest
android/            projeto Android (Kotlin + Chaquopy)
criar_db_demo.py    gerador do banco de demonstração
deploy/             unidades systemd pra rodar num servidor Linux
```

## Licença

[MIT](LICENSE). Use, modifique e distribua à vontade, mantendo o aviso de copyright.
