#!/usr/bin/env bash
# Compila o APK e instala no aparelho ligado por USB. Um comando só.
#
#   ./android/instalar.sh
#
# Reinstala por cima sem apagar dado: o banco vive em filesDir (ver CF_DATA_DIR em
# servidor.py) e sobrevive a `adb install -r`. Pra começar do zero de propósito,
# use ./android/instalar.sh --limpar
set -euo pipefail
cd "$(dirname "$0")"

# A JDK é a que vem dentro do Android Studio. Não instale outra por fora — duas
# versões de Java no PATH é a origem clássica de erro críptico de Gradle.
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"

PACOTE="com.rena.financeiro"
APK="app/build/outputs/apk/debug/app-debug.apk"

# --- 1. tem aparelho? ------------------------------------------------------
estado=$(adb devices | awk 'NR>1 && NF {print $2; exit}')
case "${estado:-}" in
  device) : ;;
  unauthorized)
    echo "❌ O celular está conectado mas não autorizou este Mac."
    echo "   Olhe a tela dele e toque em Permitir na caixa 'Permitir depuração USB?'."
    exit 1 ;;
  "")
    echo "❌ Nenhum aparelho conectado."
    echo "   Confira o cabo e se a Depuração USB continua ligada em Opções do desenvolvedor."
    exit 1 ;;
  *)
    echo "❌ Aparelho em estado inesperado: $estado"; adb devices; exit 1 ;;
esac
aparelho=$(adb shell getprop ro.product.model 2>/dev/null | tr -d '\r')
echo "📱 $aparelho"

# --- 2. compila ------------------------------------------------------------
echo "🔨 Compilando…"
./gradlew --console=plain assembleDebug -q

# --- 3. rede de segurança --------------------------------------------------
# O banco NUNCA pode entrar no APK (histórico financeiro + tokens + secret_key).
# A lista de inclusão do build.gradle já garante isso, mas conferir custa 1s e o
# preço de um vazamento é mandar o extrato junto com o app pra outra pessoa.
if unzip -l "$APK" | grep -qiE '\.db( |$)'; then
  echo "🛑 ABORTADO: há um arquivo .db dentro do APK. Não instale nem compartilhe."
  unzip -l "$APK" | grep -iE '\.db( |$)'
  exit 1
fi

# --- 4. instala ------------------------------------------------------------
if [ "${1:-}" = "--limpar" ]; then
  echo "🧹 Desinstalando (apaga os dados do app no celular)…"
  adb uninstall "$PACOTE" >/dev/null 2>&1 || true
fi
echo "📦 Instalando $(du -h "$APK" | cut -f1)…"
adb install -r "$APK"

# --- 5. abre e vê se fica de pé --------------------------------------------
adb shell am start -n "$PACOTE/.MainActivity" >/dev/null
echo "🚀 Abrindo…"
sleep 4
if adb shell pidof "$PACOTE" >/dev/null 2>&1; then
  echo "✅ De pé no celular."
else
  echo "💥 Abriu e morreu. Últimas linhas do log:"
  adb logcat -d -t 400 2>/dev/null \
    | grep -iE "AndroidRuntime|python|chaquopy|$PACOTE" | tail -30
  exit 1
fi
