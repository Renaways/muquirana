# Política de Privacidade

Última atualização: 12 de dezembro de 2026.

Este documento explica, nos termos da Lei Geral de Proteção de Dados (Lei 13.709/2018, a **LGPD**), o que o Muquirana faz com os seus dados.

O Muquirana é um **controle financeiro**: um lugar pra você anotar e organizar suas contas, no lugar da planilha. Ele **não movimenta dinheiro**, não se conecta à sua conta bancária, não faz pagamentos nem investimentos e não dá recomendação financeira. Tudo o que aparece nele é o que você mesmo registrou ou importou. Em resumo: **seus dados ficam no seu aparelho e ninguém além de você tem acesso a eles**, nem quem escreveu o app.

## 1. Onde seus dados ficam

- Tudo o que você registra (lançamentos, cartões, investimentos, inventário, notas fiscais, anexos, senha e configurações) fica num arquivo dentro do armazenamento privado do app, **só neste aparelho**.
- Não existe servidor, conta online ou nuvem do Muquirana. O autor do app **não recebe, não vê e não guarda** nenhum dado seu.
- Não há anúncios, rastreadores, analytics nem cookies de terceiros. O único cookie é o da sua sessão de login, que fica no próprio aparelho.

## 2. Quem é o responsável pelos dados

Como os dados nunca saem do seu aparelho para o autor, **você** é quem decide sobre eles. O uso do app por uma pessoa física para fins exclusivamente particulares está fora do alcance da LGPD (art. 4º, I). Mesmo assim, o app segue os princípios da lei: finalidade, necessidade, transparência e segurança.

## 3. Quando algum dado sai do aparelho

O app só fala com a internet nos casos abaixo. **Nenhum deles envia seu nome, e-mail ou senha.** As integrações marcadas como *opcional* ficam desligadas até você colar a sua própria chave em Configurações.

| Serviço | Quando | O que é enviado | Onde fica |
|---|---|---|---|
| Google Fonts (fonts.googleapis.com e fonts.gstatic.com) | Ao abrir o app, para baixar as fontes do visual (depois fica guardado no aparelho) | Nada pessoal: só o pedido do arquivo da fonte. O Google recebe o seu IP e dados técnicos do navegador, como em qualquer site | EUA |
| Banco Central (api.bcb.gov.br) | Ao abrir o app, no máximo uma vez por dia | Nada pessoal: só o pedido das taxas CDI e IPCA | Brasil |
| AwesomeAPI (economia.awesomeapi.com.br) | Na tela Câmbio | Nada pessoal: só a moeda (ex.: USD) | Brasil |
| GitHub (api.github.com) | Ao abrir o app, para procurar atualização (dá pra desligar) | Nada pessoal: só o pedido da versão mais recente | EUA |
| brapi.dev, *opcional* | Ao atualizar cotações | O código do ativo (ex.: PETR4) e o seu token da brapi | Brasil |
| BrasilAPI, *opcional* | Ao consultar um CNPJ na tela Empresa | O número do CNPJ | Brasil |
| Telegram, *opcional* | Alertas de vencimento e resumos, se você configurar o bot | **Descrição, valor e data das contas vencendo e resumos do mês** | Fora do Brasil |
| OpenRouter, *opcional* | Quando você conversa com o assistente pelo Telegram | **Sua pergunta e os dados financeiros necessários para respondê-la** | Fora do Brasil (EUA e provedores de IA parceiros) |

Toda requisição pela internet também revela o seu endereço IP ao serviço chamado, como acontece em qualquer acesso a um site.

**Telegram e OpenRouter guardam e tratam os dados segundo as políticas deles**, e isso caracteriza uma transferência internacional de dados (LGPD, art. 33). Você a autoriza ao colar a chave. Para interromper, é só apagar a chave em Configurações. Leia as políticas de cada serviço antes de ligar.

## 4. Arquivos que você decide compartilhar

- **Backup** (Configurações → Backup): é uma cópia completa de todos os seus dados. Guarde num lugar seguro.
- **Diagnóstico** (Configurações → Diagnóstico): é um arquivo de texto com os erros recentes e dados técnicos do aparelho (modelo de tela, versão). Ele **não** contém valores, descrições, senhas nem o conteúdo dos tokens, só se estão preenchidos ou não. O arquivo só sai do aparelho se você mesmo o enviar a alguém.

## 5. Segurança

- A senha e o PIN são guardados como *hash* (pbkdf2-sha256), nunca em texto.
- Você pode trancar o app com PIN ou digital (Configurações → Conta).
- O sistema Android protege o armazenamento privado do app contra outros apps.
- **Limite conhecido:** o arquivo de dados não é criptografado pelo próprio app. Quem tiver acesso físico ao aparelho desbloqueado e com permissões de administrador (root) consegue lê-lo. Mantenha o bloqueio de tela do celular ligado.

## 6. Seus direitos (LGPD, art. 18)

Como tudo está no seu aparelho, você exerce todos eles direto no app, sem pedir a ninguém:

- **Acesso e portabilidade:** Configurações → Backup (o arquivo completo) ou os CSVs de exportação.
- **Correção:** edite qualquer registro na própria tela.
- **Eliminação:** apague registros individualmente ou **desinstale o app**. A desinstalação apaga todos os dados do aparelho de forma definitiva, então faça um backup antes se quiser guardá-los.
- **Revogação do consentimento a terceiros:** apague a chave do Telegram, da OpenRouter ou da brapi em Configurações.

## 7. Crianças

O app não é destinado a menores de 18 anos.

## 8. Mudanças nesta política

Alterações vêm junto com as atualizações do app e ficam registradas no histórico do repositório no GitHub.

## 9. Contato

Dúvidas sobre esta política: abra uma *issue* no repositório do projeto no GitHub.
