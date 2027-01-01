import { PrivacyText } from './privacy-text';

export const PRIVACY_FR: PrivacyText = {
  title: 'Vie privée',
  lead: 'Ce que ce site sait de vous, pourquoi, pendant combien de temps, et comment le faire effacer.',
  updated: 'Dernière modification : 1 janvier 2027.',
  ownerIs: 'Responsable de ce site :',
  home: 'Page d’accueil',
  account: 'Supprimer mon compte',
  signIn: 'Se connecter pour supprimer son compte',
  parts: [
    ['En bref', [
      'Vous pouvez utiliser la carte, le replay et le guide sans compte et sans nous dire qui vous êtes.',
      'Il n’y a ni publicité, ni mesure d’audience, et rien n’est vendu ni donné à des annonceurs.',
    ]],
    ['Sans compte', [
      'Le serveur note chaque demande : heure, page demandée, durée, résultat, et la ville qui correspond à votre connexion. Votre adresse IP n’est pas gardée dans ces journaux. Ils servent à trouver les pannes et les attaques.',
      'Pour freiner ceux qui devinent des mots de passe ou demandent trop, le serveur retient des adresses IP dans sa mémoire de travail, jamais dans un fichier. Après une connexion réussie, l’adresse utilisée y est retenue 30 jours au maximum.',
    ]],
    ['Avec un compte', [
      'Nous gardons votre nom d’utilisateur, votre adresse e-mail, votre mot de passe sous une forme impossible à relire, les dates de création et de dernière connexion, et votre niveau d’accès. Le nom, le téléphone et les autres champs du profil sont facultatifs.',
      'Vos réglages et les points que vous enregistrez sont gardés aussi. Si vous remettez des cartes officielles, seuls le nom et l’empreinte du fichier sont gardés, pas le fichier.',
      'Si vous activez la deuxième étape de connexion, le secret partagé avec l’application de votre téléphone est gardé aussi, et vos codes de secours sous une forme impossible à relire.',
      'Votre adresse e-mail sert à vous connecter et à récupérer votre compte. Elle ne sert à aucun message publicitaire.',
      'Si vous vous connectez avec Google, Facebook ou X, ce service nous donne votre identifiant chez lui, votre nom et votre adresse e-mail. Il apprend que vous utilisez ce site. Nous ne voyons jamais son mot de passe.',
      'Vos connexions, les essais refusés et les changements faits aux comptes sont notés avec le numéro du compte, sans votre nom ni votre adresse.',
    ]],
    ['Vos points privés', [
      'Un point de bruit privé peut montrer où vous habitez. Les autres visiteurs ne le voient pas. Les administrateurs qui gèrent les points publics le voient dans une liste, avec le nom de votre compte, et peuvent en faire un point public ; il ne porte alors plus votre nom.',
      'Avec un compte gratuit, il est effacé quand vous vous déconnectez, ou une heure après votre départ.',
    ]],
    ['Dans votre navigateur', [
      'Le site n’utilise aucun cookie de publicité ou de suivi. Il garde dans votre navigateur ce qu’il lui faut pour fonctionner : votre session, votre langue, votre thème, vos réglages de carte. Effacer les données du site dans votre navigateur les supprime.',
      'Un cookie sert uniquement pendant une connexion avec Google, Facebook ou X.',
    ]],
    ['Autres services', [
      'Le site et ses données sont hébergés par Microsoft Azure, dans la région Europe de l’Ouest.',
      'Les fonds de carte et les photos d’avions viennent directement d’autres services, comme OpenStreetMap, CARTO, VersaTiles, la NASA ou Planespotters. Comme pour toute page web, ils reçoivent votre adresse IP. Certains sont hors de l’Union européenne.',
      'Le texte d’une adresse que vous cherchez est envoyé à Nominatim, le service d’OpenStreetMap.',
      'Une adresse trouvée par la recherche est aussi arrondie à 10 m environ et envoyée à notre serveur, qui y calcule le bruit des avions du dernier jour enregistré. Elle ne sert qu’à la réponse, reste quelques heures au plus dans la mémoire du serveur, sans votre nom ni votre adresse IP, et n’est écrite ni dans notre base de données ni dans les journaux. Le rapport PDF est fait dans votre navigateur.',
      'Le lieu que vous donnez dans « Quel était cet avion ? » est arrondi à 10 m environ, ne sert qu’à la réponse, et n’est écrit ni dans notre base de données ni dans les journaux. La position de votre appareil n’est utilisée que si vous appuyez sur le bouton et si votre navigateur l’autorise.',
    ]],
    ['Avions', [
      'Les positions affichées sont envoyées par les avions eux-mêmes et reçues par des réseaux publics. Un avion peut appartenir à un particulier : si le vôtre est affiché et que cela vous pose problème, écrivez-nous.',
    ]],
    ['Combien de temps', [
      'Compte et ce qui lui appartient : jusqu’à ce que vous le supprimiez. Nous ne supprimons aucun compte faute d’usage.',
      'Session : 12 heures après la connexion.',
      'Journaux du serveur : 90 jours.',
      'Copies de sécurité des comptes : une par jour, effacées définitivement après 37 jours au maximum. Un compte supprimé y reste jusque-là.',
    ]],
    ['Ce qui nous le permet', [
      'Compte, réglages et points : vous donner le service que vous demandez (article 6.1.b du RGPD).',
      'Journaux, limites et copies de sécurité : notre intérêt légitime à avoir un site qui fonctionne et qui est sûr (article 6.1.f).',
    ]],
    ['Vos droits', [
      'Vous pouvez voir et corriger vos données dans la page de votre compte. Vous pouvez aussi en demander une copie, demander de les effacer ou d’en limiter l’usage, ou vous y opposer : écrivez à l’adresse ci-dessus. Nous répondons dans le mois.',
      'Si la réponse ne vous convient pas, vous pouvez vous plaindre à l’Autorité de protection des données belge : www.autoriteprotectiondonnees.be.',
    ]],
    ['Supprimer votre compte', [
      'Ouvrez la page de votre compte, puis « Supprimer mon compte » tout en bas. Votre profil, vos réglages, vos points et vos connexions liées sont effacés aussitôt, sans retour possible.',
      'Si vous ne pouvez plus vous connecter, écrivez à l’adresse ci-dessus, depuis l’adresse e-mail du compte.',
    ]],
  ],
};
