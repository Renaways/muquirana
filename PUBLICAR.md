# Publicar uma versão nova

A atualização automática do app lê o **último release público** do repositório no GitHub (`REPO_GITHUB` em `app.py`). A **tag** diz a versão, e o `.apk` anexado é o que o celular baixa.

## Passo a passo

1. **Suba a versão** em `app.py`:
   ```python
   APP_VERSAO = "1.2.0"
   ```
   Essa é a fonte única: o `android/app/build.gradle` lê dela o `versionName` e o `versionCode` (1.2.0 → 10200). A versão tem que **crescer** a cada release, senão o Android recusa instalar por cima.

2. **Anote as mudanças** no `CHANGELOG.md`.

3. **Rode os testes:**
   ```bash
   python3 -m pytest tests -q
   ```

4. **Gere o APK de release:**
   ```bash
   cd android
   JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleRelease
   ```
   Sai em `android/app/build/outputs/apk/release/app-release.apk`.

5. **Publique no GitHub.** A tag precisa ser `v` + a versão:
   ```bash
   cp android/app/build/outputs/apk/release/app-release.apk Muquirana-1.2.0.apk
   gh release create v1.2.0 Muquirana-1.2.0.apk --title "1.2.0" --notes-file notas.md
   ```
   O texto de `--notes` aparece pro usuário em Configurações → Atualizações, então escreva pra quem usa o app, não pra quem programa.

Em até 6 horas (o cache do servidor) todo app aberto mostra a faixa "Nova versão". Pelo botão "Procurar atualização agora" aparece na hora.

## A chave de assinatura: não perca

O APK de release é assinado com `android/release.keystore`, cujas senhas ficam em `android/keystore.properties`. **Os dois ficam fora do git.**

- O Android só aceita uma atualização assinada **com a mesma chave** do app instalado.
- **Se a chave for perdida**, nenhum APK novo instala por cima. Quem usa o app teria que desinstalar, e desinstalar **apaga os dados**.
- **Faça agora uma cópia dos dois arquivos** num lugar seguro e fora deste computador, como um gerenciador de senhas ou um pendrive guardado.

## Repositório privado?

Com o repositório **privado**, a API do GitHub responde 404 pra quem não está logado, e a atualização automática não acha nada. Pra ela funcionar, o repositório (ou pelo menos os releases) precisa ser público.
