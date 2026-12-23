# MGU Custom Apps en español

Original: https://github.com/cauliflowermossgrape/idrive7-apps · Guía completa (en inglés): [README.md](README.md)

Traducción al español: Rubén Ríos ([rubenrios](https://github.com/rubenrios))

Esta página explica solo lo propio de la versión en español. Todo lo demás (qué hace cada app,
requisitos, acceso root a la unidad, SDK de BMW, riesgos) está en el README principal y vale igual.

## Cómo instalar: A, B o C

| | Para quién | Actualizaciones | Codificación con E-Sys |
|---|---|---|---|
| **A. [Te instalamos las apps para iDrive 7](https://idriveapps.com/)** (iDriveApps.com) | todo el mundo: sin programar | automáticas (con MGU Store) | ninguna |
| **B. [MGU Store](https://github.com/robertnisipeanu/mgu-store)** (recomendado) | usuarios avanzados con acceso root por SSH | automáticas | durante el proceso de root |
| **C. Compilar e instalar tú mismo** | desarrolladores | a mano: compilar y enviar de nuevo | durante el proceso de root |

**A.** ¿No te manejas con el acceso root, SSH y la compilación? [Te instalamos las apps para iDrive 7](https://idriveapps.com/): apps personalizadas para BMW iDrive 7, de iDriveApps. Sin experiencia en programación ni en informática. iDriveApps instala MGU Store en la unidad de tu BMW, y desde entonces instalas, actualizas y quitas las apps tú mismo desde la pantalla del coche, con actualizaciones automáticas.

**B.** [MGU Store](https://github.com/robertnisipeanu/mgu-store) es una tienda de apps para la unidad: este repositorio es una de sus fuentes integradas, así que todas las apps están ahí y **se mantienen actualizadas automáticamente**; por eso es la opción recomendada. Necesitas acceso root por SSH y la clave privada de root (herramientas como [idrive7-8-ssh-root](https://github.com/cauliflowermossgrape/idrive7-8-ssh-root) lo configuran) y un ordenador conectado al coche. El comando de instalación está en el [README de MGU Store](https://github.com/robertnisipeanu/mgu-store#install).

**C.** Compila los paquetes en tu PC y envíalos al coche por SSH: lo que sigue en esta página, y la guía completa (en inglés) en el [README principal](README.md#3-option-c-step-by-step).

## Qué incluye

- **Todas las apps en español**: títulos, pestañas, botones, ajustes, mensajes y las páginas que dibuja
  cada app. Son unos 2600 textos en `kit/runtime/locales/es.tsv`.
- **Fuentes con tildes**: el paquete en español lleva sus propias versiones de las fuentes del kit
  (`label`, `bold`, `light` y `num`) con á, é, í, ó, ú, ü, ñ, ¿ y ¡ añadidas. Las letras que ya tenían
  quedan exactamente igual, así que un texto sin tildes ocupa lo mismo que en inglés.
- **Fechas en español en Service**: «15 de septiembre de 2027», «en 10 meses», «2 meses de retraso».
  Los nombres de los elementos de mantenimiento que da un iDrive en español («Líquido de frenos»…)
  se muestran tal cual los da el coche.
- **Plurales y abreviaturas**: «1 avería / 3 averías», «mín. 70», «máx. 7200», «hace 5 min».
- **Crédito de la traducción**: una línea discreta en una esquina y una fila en Ajustes, solo en el paquete en español.

La versión en inglés no cambia: sin `--language es` se genera exactamente lo mismo que antes.

## Generar los paquetes

Igual que el ruso o el coreano, cada paquete va en un solo idioma y no hay selector dentro de la app.
Se elige al generarlo con `--language es` (también vale `es-ES` o `es_ES`):

```sh
python3 kit/tools/build.py --language es              # todas las apps -> dist/<id>@<versión>-es.1.mgu
python3 kit/tools/build.py --language es redline      # solo una app
python3 kit/tools/make_kit.py --language es           # kit para el coche -> dist/mgu-custom-apps-es(.tar.gz)
```

(En Windows, `python` en lugar de `python3`.)

Para instalar el kit en el coche se usa `deploy/push-to-car.sh` o `deploy/push-to-car.ps1` como dice el
README principal, indicando el kit en español:

```sh
KIT=dist/mgu-custom-apps-es HU=root@<ip-de-la-unidad> PORT=22 KEY=~/.ssh/id_mgu deploy/push-to-car.sh check
KIT=dist/mgu-custom-apps-es HU=root@<ip-de-la-unidad> PORT=22 KEY=~/.ssh/id_mgu deploy/push-to-car.sh install
```

```powershell
powershell -ExecutionPolicy Bypass -File deploy\push-to-car.ps1 install -Key <ruta>\id_rsa -Ip <ip-de-la-unidad> -Kit dist\mgu-custom-apps-es.tar.gz
```

Instalar el paquete de otro idioma sustituye al anterior, como una actualización.

## Vista previa sin SDK

Sin el SDK de BMW se puede ver cómo queda en el PC (no genera nada instalable):

```sh
python3 kit/tools/build.py --language es --preview-only redline service
node kit/tools/preview.js dist/redline preview/es/redline wait=3 BTN_PAGE wait=1
node kit/tools/preview.js dist/service preview/es/service wait=3
```

## Lo que sigue en inglés

- Las **descripciones de averías** del Escáner de averías: la base de datos de textos es solo en inglés.
  Los estados, botones y mensajes del escáner sí están traducidos.
- Los **nombres propios y siglas**: BMW, M Vitals, eDrive, xDrive, HUD, DME, EGS, DSC, OBD, UDS…, los
  nombres de los temas de color y los episodios de Doom.
- Los **modos de conducción** (Sport, Comfort, Eco Pro, Hybrid…), escritos como en la app en inglés.
- Cualquier texto nuevo que aún no esté en el catálogo: se ve en inglés hasta que se añade.

## Corregir o ampliar la traducción

1. Edita `kit/runtime/locales/es.tsv` (una línea por texto: `inglés<TAB>español`; la clave inglesa no
   se toca). Los plurales llevan dos formas: `fault|faults<TAB>avería|averías`.
2. Genera el JSON y comprueba:

   ```sh
   python3 kit/tools/sync_locales.py es
   cd kit/tools && python3 test_es.py
   ```

3. Si la traducción usa un carácter que no está en las fuentes (el test lo dice), vuelve a generarlas.
   Hace falta Pillow **con raqm** (libraqm, libfribidi y libharfbuzz) y la fuente Ubuntu
   (`Ubuntu[wdth,wght].ttf`, paquete `fonts-ubuntu`):

   ```sh
   python3 kit/tools/bake_spanish.py /usr/share/fonts/truetype/ubuntu/Ubuntu[wdth,wght].ttf
   ```

   Sin raqm, Pillow redondea el ancho de las letras y el script se para, porque las fuentes no
   coincidirían con las inglesas.
