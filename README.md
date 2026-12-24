# zawenpay-connect

SDK serveur JavaScript pour **ZawenConnect** : reliez des vendeurs à votre place de marché, encaissez avec une commission, suivez les versements et demandez des remboursements. Node 18+, aucune dépendance.

**Serveur uniquement.** La clé de plateforme `pk_…` ne doit jamais atteindre un navigateur ni une application mobile. Les clés V1 (`sk_…`) sont refusées.

```js
import { ZawenConnect, pkcePair, verifyEvent } from 'zawenpay-connect';

const zp = new ZawenConnect(process.env.ZAWEN_PLATFORM_KEY); // pk_live_… ou pk_test_…

// 1. Relier un vendeur (PKCE)
const { verifier, challenge } = pkcePair();           // gardez `verifier` côté serveur
const session = await zp.createOnboardingSession({ redirectUrl: 'https://maplace.cd/connect/retour', state: 'abc', codeChallenge: challenge });
// redirigez le vendeur vers session.url ; au retour, échangez le code :
const account = await zp.exchangeCode({ code, codeVerifier: verifier });

// 2. Vendre : un devis (frais et répartition figés), puis le paiement
const quote = await zp.createQuote({ connectedAccountId: account.account_id, amountMinor: 200000, currency: 'USD', method: 'mobile_money',
  feePayer: 'merchant', commissionRuleId: 'rule_…', reference: 'commande-1042' });
const payment = await zp.createPayment({ quoteId: quote.id, connectedAccountId: account.account_id, phone: '243810000000' });

// 3. Suivre : état de chaque part (vendeur, commission, frais) et preuve du versement
const p = await zp.getPayment(payment.id);
const commission = await zp.getAllocation(`${payment.id}:platform_fee`); // in_platform_wallet → payout_pending → paid_out (+ proof)
for await (const s of zp.settlements()) console.log(s);

// 4. Rembourser (approuvé par ZawenPay)
await zp.requestRefund({ paymentId: payment.id, amountMinor: 20000, reason: 'Client non livré' });
```

## Points importants

- **Montants** : entiers en unités mineures, divisés par 100 pour USD **et** CDF (`10000` = 100,00 USD). En CDF Mobile Money, multiple de 100.
- **Idempotence** : `createPayment` et `requestRefund` envoient une `Idempotency-Key` fixée une seule fois par appel (la vôtre via `{ idempotencyKey }`, sinon un UUID). Un réessai réseau rejoue la même opération, il n'en crée pas une seconde.
- **Réessais** : seules les lectures et les créations idempotentes sont réessayées sur erreur réseau ou 5xx. Une erreur 4xx n'est jamais réessayée.
- **Erreurs** : `ZawenConnectError` avec `status` et `code`. La clé n'apparaît jamais dans un message ni dans `console.log(zp)`.

## Recevoir les événements

```js
app.post('/zawen/events', express.raw({ type: 'application/json' }), (req, res) => {
  const event = verifyEvent(req.body.toString('utf8'), req.get('x-signature'), process.env.ZAWEN_EVENT_SECRET); // lève une erreur si la signature est fausse
  // Dédoublonnez sur event.id (ou X-Delivery-Id) : un rejeu renvoie le même identifiant.
  // L'événement est un avis : relisez l'état avec zp.getPayment() avant d'agir.
  res.sendStatus(200);
});
```

Documentation de l'API : https://zawenpay.com/api-docs#connect · Spécification : https://zawenpay.com/openapi-connect.json
