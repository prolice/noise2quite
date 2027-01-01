import { PrivacyText } from './privacy-text';

export const PRIVACY_EN: PrivacyText = {
  title: 'Privacy',
  lead: 'What this site knows about you, why, for how long, and how to have it erased.',
  updated: 'Last change: 1 January 2027.',
  ownerIs: 'Responsible for this site:',
  home: 'Home page',
  account: 'Delete my account',
  signIn: 'Sign in to delete your account',
  parts: [
    ['In short', [
      'You can use the map, the replay and the guide without an account and without telling us who you are.',
      'There is no advertising, no audience measurement, and nothing is sold or given to advertisers.',
    ]],
    ['Without an account', [
      'The server notes each request: time, page asked, duration, result, and the town that corresponds to your connection. Your IP address is not kept in these logs. They serve to find faults and attacks.',
      'To slow down whoever guesses passwords or asks for too much, the server holds IP addresses in its working memory, never in a file. After a successful sign-in, the address used is remembered there for 30 days at most.',
    ]],
    ['With an account', [
      'We keep your username, your e-mail address, your password in a form that cannot be read back, the dates of creation and of last sign-in, and your access level. The name, the phone number and the other fields of the profile are optional.',
      'Your settings and the points you save are kept too. If you hand in official charts, only the name and the fingerprint of the file are kept, not the file.',
      'If you turn on the second step of the sign-in, the secret shared with the application on your phone is kept too, and your recovery codes in a form that cannot be read back.',
      'Your e-mail address serves to sign in and to recover your account. It serves for no advertising message.',
      'If you sign in with Google, Facebook or X, that service gives us your identifier there, your name and your e-mail address. It learns that you use this site. We never see its password.',
      'Your sign-ins, the refused attempts and the changes made to accounts are noted with the number of the account, without your name or your address.',
    ]],
    ['Your private points', [
      'A private noise point can show where you live. The other visitors do not see it. The administrators who manage the public points see it in a list, with the name of your account, and can turn it into a public point; it then no longer carries your name.',
      'With a free account it is erased when you sign out, or one hour after you leave.',
    ]],
    ['In your browser', [
      'The site uses no advertising or tracking cookie. It keeps in your browser what it needs to work: your session, your language, your theme, your map settings. Erasing the data of the site in your browser removes them.',
      'A cookie is used only while you sign in with Google, Facebook or X.',
    ]],
    ['Other services', [
      'The site and its data are hosted by Microsoft Azure, in the region West Europe.',
      'The backgrounds of the map and the photos of aircraft come straight from other services, such as OpenStreetMap, CARTO, VersaTiles, NASA or Planespotters. As with any web page, they receive your IP address. Some are outside the European Union.',
      'The text of an address you search for is sent to Nominatim, the service of OpenStreetMap.',
      'An address found by the search is also rounded to about 10 m and sent to our server, which computes the aircraft noise of the last recorded day there. It serves only for the answer, stays at most a few hours in the memory of the server, without your name or your IP address, and is written neither in our database nor in the logs. The PDF report is made in your browser.',
      'A place you ask about in “Which aircraft was that?” is rounded to about 10 m, serves only for the answer, and is written neither in our database nor in the logs. The position of your device is used only if you press the button and your browser allows it.',
    ]],
    ['Aircraft', [
      'The positions shown are sent by the aircraft themselves and received by public networks. An aircraft can belong to a private person: if yours is shown and this is a problem for you, write to us.',
    ]],
    ['How long', [
      'Account and what belongs to it: until you delete it. We delete no account for lack of use.',
      'Session: 12 hours after you sign in.',
      'Logs of the server: 90 days.',
      'Safety copies of the accounts: one a day, erased for good after 37 days at most. A deleted account stays in them until then.',
    ]],
    ['Why we may do this', [
      'Account, settings and points: to give you the service you ask for (article 6.1.b of the GDPR).',
      'Logs, limits and safety copies: our legitimate interest in a site that works and is safe (article 6.1.f).',
    ]],
    ['Your rights', [
      'You can see and correct your data in the page of your account. You can also ask for a copy, ask us to erase or limit them, or object to their use: write to the address above. We answer within one month.',
      'If the answer does not suit you, you can complain to the Belgian Data Protection Authority: www.autoriteprotectiondonnees.be.',
    ]],
    ['Delete your account', [
      'Open the page of your account, then “Delete my account” at the bottom. Your profile, your settings, your points and your linked sign-ins are erased at once, without going back.',
      'If you can no longer sign in, write to the address above, from the e-mail address of the account.',
    ]],
  ],
};
