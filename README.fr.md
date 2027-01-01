# Two Thumbs

**Un clavier tactile pour les tablettes sous GNOME, qui suit le rythme de tes deux pouces.**

*[English version](README.md)*

![Styles sombre et clair en portrait](docs/portrait.png)

Two Thumbs est une extension GNOME Shell. Elle ne remplace pas le clavier à l'écran : elle retravaille
celui de GNOME, qui s'ouvre donc toujours tout seul, y compris sur l'écran de verrouillage.

> **Écrit avec une IA.** Le code a été écrit par Claude (Anthropic), dirigé et testé par quelqu'un qui
> s'en sert tous les jours sur une tablette (Lenovo Legion Tab, Arch Linux ARM). Si tu préfères ne pas
> utiliser de code écrit par une IA, te voilà prévenu. Il est partagé tel quel : les signalements de
> bugs sont les bienvenus, mais sans promesse de suivi.

## Ce qu'il fait

- **Pas de lettres perdues.** GNOME traite chaque touche comme un bouton isolé : un appui entre deux
  touches, un doigt qui dérape ou un second pouce posé trop tôt peuvent faire perdre une lettre. Ici, le
  clavier suit chaque doigt et choisit la touche la plus proche.
- **Pleine largeur**, en portrait et en paysage, avec une hauteur réglable.
- **Coupé en deux en paysage**, si tu l'actives dans les réglages : une moitié sous chaque pouce
  ([voir plus bas](#clavier-coupé-en-deux)).
- **Chiffres et signes sans changer de page** : glisse vers le bas sur une lettre
  ([voir plus bas](#glisser-vers-le-bas-pour-les-chiffres-et-les-signes)).
- **Touches copier et coller** : tout sélectionner, couper, copier et coller sans appui long dans l'appli
  ([voir plus bas](#copier-et-coller)).
- **Mots proposés** en français et en anglais, ensemble ou séparément. On touche un mot pour le prendre :
  rien n'est corrigé dans ton dos. Les accents oubliés et les fautes de frappe courantes sont compris
  (`etre` → `être`, `daccord` → `d'accord`). Touche un mot déjà écrit pour voir par quoi le remplacer.
- **Un coup de main aux applis où le clavier reste fermé** : choisis-les dans les réglages
  ([voir plus bas](#les-applis-où-le-clavier-reste-fermé)).
- **Bulle des lettres** au-dessus du doigt, jamais pendant la saisie d'un mot de passe.
- **Vibration** à chaque touche, de force réglable, si Linux sait utiliser le moteur de la tablette.
- **Fenêtres qui remontent quand il faut** : corrige plusieurs cas où Firefox restait caché derrière le
  clavier, ou remontait pour rien.

### Clavier coupé en deux

![Clavier coupé en deux](docs/split.png)

La disposition suit celle du clavier coupé d'Apple : environ cinq lettres par rangée de chaque côté, avec Effacer
et Entrée sous le pouce droit. Seuls le G et le V sont des deux côtés, pour l'un ou l'autre pouce (en QWERTY et en
AZERTY). Il s'active dans les réglages, où la largeur des moitiés se règle aussi. Il ne sert qu'en paysage.

### Glisser vers le bas pour les chiffres et les signes

![Glisser vers le bas sur le T écrit un 5](docs/slide-down.png)

Chaque lettre montre en petit un chiffre ou un signe. Pose le doigt sur la lettre et glisse vers le bas pour
l'écrire : les chiffres sur la première rangée, des signes comme `@`, `#`, `!` et `?` sur les deux autres. Remonte
le doigt avant de relâcher pour retrouver la lettre. Ça marche en portrait et en paysage, sur GNOME 51, et se
coupe dans les réglages.

### Copier et coller

Touche le bouton à gauche des mots proposés : **Tout**, **Couper**, **Copier** et **Coller** prennent leur
place. Pour sélectionner une partie du texte, garde le doigt sur Espace et glisse. Touche encore le bouton
pour retrouver les mots.

![Touches copier et coller](docs/copy-paste.png)

### Les applis où le clavier reste fermé

GNOME n'ouvre son clavier que si l'appli le demande. Certaines ne le font jamais : on touche leur champ de
texte, le curseur clignote, et rien ne vient. C'est souvent le cas des gestionnaires de mots de passe et des
terminaux faits avec Qt ou Electron.

Ajoute une telle appli à **Applis aidées** dans les réglages. Ensuite, quand tu touches un de ses champs de
texte au doigt ou au stylet, Two Thumbs ouvre lui-même le clavier. Il vérifie d'abord auprès de GNOME qu'un
champ de texte est actif, et que tu as touché près du curseur : un bouton ne fait donc pas surgir le clavier.
Rien ne change dans les applis qui ne sont pas dans la liste.

Il ne peut rien pour une appli qui ne signale pas ses champs de texte à GNOME, par exemple une appli qui passe
par XWayland. Une appli Electron doit parfois être lancée avec
`--ozone-platform=wayland --enable-wayland-ime --wayland-text-input-version=3`.

L'idée vient de [TechNick Native OSK Fix](https://github.com/nicksimoneau/technick-native-osk-fix), qui ouvre le
clavier dans toutes les applis et corrige aussi des problèmes de fenêtre de Chromium et de ChatGPT. Utilise
l'un ou l'autre, pas les deux.

### Les appuis longs

Garde le doigt sur une touche un peu moins d'une demi-seconde :

| Touche | Ce qui se passe |
|---|---|
| **Espace** | Glisse sans lever le doigt pour déplacer le curseur dans le texte : lettre par lettre à gauche et à droite, ligne par ligne en haut et en bas. |
| **Une lettre** | Ses accents s'ouvrent (`e` → `é`, `è`, `ê`…). Glisse jusqu'à celui que tu veux et relâche. Si tu relâches sans glisser, le menu reste ouvert et tu peux toucher un accent. |
| **Effacer** | Efface en continu, lettre par lettre puis mot par mot. |
| **Majuscule** | Verrouille les majuscules. |

En paysage, GNOME 51 seul, puis avec Two Thumbs :

![Paysage, avant et après](docs/landscape-before-after.png)

## Il faut

- GNOME Shell **51**, ou **50** avec des fonctions en moins : le suivi des doigts, le glissement vers le
  bas pour les chiffres, le glissement vers les accents et le déplacement du curseur demandent la version 51.
- `python3`, pour les mots proposés et la vibration. Aucun paquet Python à installer.

## Installer

```sh
curl -fL https://github.com/Bootsan/two-thumbs/releases/latest/download/two-thumbs.tar.gz | tar xz
bash two-thumbs/install.sh
```

Ou télécharge `two-thumbs.tar.gz` depuis la [dernière version](https://github.com/Bootsan/two-thumbs/releases/latest),
où les changements sont indiqués.

Ferme ensuite ta session et rouvre-la. Si un moteur de vibration est trouvé, l'installateur demande ton
mot de passe une fois, pour ajouter une règle udev qui en ouvre l'accès à la personne connectée.

Pour mettre à jour, relance les deux
mêmes commandes : tes réglages et les mots retenus sont gardés. Pour tout retirer, mots retenus compris :

```sh
bash two-thumbs/install.sh uninstall
```

Coupe les autres extensions qui modifient le clavier à l'écran. [TouchUp](https://extensions.gnome.org/extension/8102/touchup/)
peut rester : si sa bulle des lettres est active, c'est elle qui sert.

## Réglages

![Réglages](docs/settings.png)

Ouvre-les depuis l'application **Extensions** ou depuis **Extension Manager**. Aucune n'est obligatoire : si tu
n'as ni l'une ni l'autre, cette commande ouvre la même fenêtre.

```sh
gnome-extensions prefs two-thumbs@tablet
```

Les deux sont sur Flathub : [Extensions](https://flathub.org/apps/org.gnome.Extensions),
[Extension Manager](https://flathub.org/apps/com.mattjakeman.ExtensionManager).

## Vie privée

Rien ne sort de l'appareil, et l'extension n'utilise pas le réseau. Les mots absents du dictionnaire sont
retenus après deux frappes, dans `~/.local/share/two-thumbs`. Jamais dans les champs de mot de passe, les
terminaux ou les fenêtres privées (reconnues à leur titre, en français et en anglais). Tout se coupe et
s'efface dans les réglages.

## Limites connues

- Les mots proposés n'existent qu'en français et en anglais. Sur un système dans une autre langue, la
  barre reste cachée tant qu'on n'a pas choisi une langue dans les réglages. Le français s'active tout seul
  si la langue du système, les formats régionaux ou une disposition de clavier sont français ; sinon, il se
  choisit dans les réglages.
- La suite des phrases est devinée d'après des livres : le ton est parfois un peu littéraire.
- L'extension modifie des parties internes de GNOME Shell : une nouvelle version de GNOME peut la casser.
- Essayée sur une seule vraie tablette, et dans des sessions GNOME 50 et 51 virtuelles avec toucher simulé.

## Licence

Le code est sous [GPL-2.0-or-later](LICENSE), comme GNOME Shell. La base de mots `extension/words.db` est
sous CC BY-SA 4.0 : ses sources sont dans [DATA-LICENSE.md](DATA-LICENSE.md).

`extension/open.js` s'inspire de [TechNick Native OSK Fix](https://github.com/nicksimoneau/technick-native-osk-fix),
sous [licence MIT](extension/LICENSE-TechNick).

Ce projet n'est pas affilié à GNOME.
