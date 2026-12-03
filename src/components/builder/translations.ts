export type SupportedLanguage = 'en' | 'de' | 'fr' | 'es' | 'pl' | 'ro';

const LOCALES: SupportedLanguage[] = ['en', 'de', 'fr', 'es', 'pl', 'ro'];

const LOCALE_LABELS: Record<SupportedLanguage, string> = {
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  pl: 'Polski',
  ro: 'Română',
};

export const LANGUAGE_OPTIONS = LOCALES.map((value) => ({
  label: LOCALE_LABELS[value],
  value,
})) as ReadonlyArray<{ label: string; value: SupportedLanguage }>;

type LocaleTuple = [en: string, de: string, fr: string, es: string, pl: string, ro: string];
type Catalog = Record<string, LocaleTuple>;

const addressLabels: Catalog = {
  'address.fullNameLabel': ['Full Name *', 'Vollständiger Name *', 'Nom complet *', 'Nombre completo *', 'Imię i nazwisko *', 'Nume complet *'],
  'address.countyLabel': ['County *', 'Kreis *', 'Département *', 'Condado *', 'Powiat *', 'Județ *'],
  'address.selectCounty': ['Select county', 'Kreis auswählen', 'Sélectionner le département', 'Seleccionar condado', 'Wybierz powiat', 'Selectează județul'],
  'address.emailLabel': ['Email Address *', 'E-Mail-Adresse *', 'Adresse e-mail *', 'Correo electrónico *', 'Adres e-mail *', 'Adresă de e-mail *'],
  'address.firstNameLabel': ['First Name *', 'Vorname *', 'Prénom *', 'Nombre *', 'Imię *', 'Prenume *'],
  'address.lastNameLabel': ['Last Name *', 'Nachname *', 'Nom *', 'Apellido *', 'Nazwisko *', 'Nume *'],
  'address.phoneLabel': ['Phone Number *', 'Telefonnummer *', 'Numéro de téléphone *', 'Número de teléfono *', 'Numer telefonu *', 'Număr de telefon *'],
  'address.addressLabel': ['Address *', 'Adresse *', 'Adresse *', 'Dirección *', 'Adres *', 'Adresă *'],
  'address.streetLabel': ['Street Address *', 'Straße *', 'Adresse *', 'Calle *', 'Ulica i numer domu *', 'Stradă și număr *'],
  'address.aptLabel': ['Apt, Suite, etc. (optional)', 'Wohnung, Suite usw. (optional)', 'Appt, bâtiment, etc. (optionnel)', 'Depto, suite, etc. (opcional)', 'Numer mieszkania, klatka itp. (opcjonalnie)', 'Bloc, scară, apartament (opțional)'],
  'address.cityLabel': ['City *', 'Stadt *', 'Ville *', 'Ciudad *', 'Miejscowość *', 'Localitate *'],
  'address.stateLabel': ['State *', 'Bundesland *', 'Région *', 'Estado *', 'Województwo *', 'Județ *'],
  'address.selectState': ['Select State', 'Bundesland auswählen', 'Sélectionner la région', 'Seleccionar estado', 'Wybierz województwo', 'Selectează județul'],
  'address.stateProvince': ['State/Province', 'Bundesland/Provinz', 'Région/Province', 'Estado/Provincia', 'Województwo', 'Județ'],
  'address.zipLabel': ['ZIP/Postal Code *', 'Postleitzahl *', 'Code postal *', 'Código postal *', 'Kod pocztowy *', 'Cod poștal *'],
  'address.countryLabel': ['Country *', 'Land *', 'Pays *', 'País *', 'Kraj *', 'Țară *'],
  'address.autocompleteHint': ['Start typing to search for your address', 'Beginnen Sie mit der Eingabe, um Ihre Adresse zu suchen', 'Commencez à taper pour rechercher votre adresse', 'Comience a escribir para buscar su dirección', 'Zacznij pisać, aby wyszukać swój adres', 'Începe să tastezi pentru a-ți căuta adresa'],
  'address.manualEntry': ['Enter address manually →', 'Adresse manuell eingeben →', 'Saisir l\'adresse manuellement →', 'Ingresar dirección manualmente →', 'Wpisz adres ręcznie →', 'Introdu adresa manual →'],
  'address.billingSameAsShipping': ['Billing address same as shipping', 'Rechnungsadresse entspricht Lieferadresse', 'L\'adresse de facturation est identique à l\'adresse de livraison', 'La dirección de facturación es la misma que la de envío', 'Adres rozliczeniowy taki sam jak adres dostawy', 'Adresa de facturare este aceeași cu adresa de livrare'],
  'address.billingAddress': ['Billing Address', 'Rechnungsadresse', 'Adresse de facturation', 'Dirección de facturación', 'Adres rozliczeniowy', 'Adresă de facturare'],
};

const addressPlaceholders: Catalog = {
  'address.fullNamePlaceholder': ['John Doe', 'Max Mustermann', 'Jean Dupont', 'Juan García', 'Anna Kowalska', 'Ana Popescu'],
  'address.emailPlaceholder': ['john.doe@example.com', 'ihre@email.com', 'votre@email.com', 'su@correo.com', 'jan.kowalski@example.com', 'ana.popescu@example.com'],
  'address.firstNamePlaceholder': ['John', 'Max', 'Jean', 'Juan', 'Anna', 'Ana'],
  'address.lastNamePlaceholder': ['Doe', 'Mustermann', 'Dupont', 'García', 'Kowalska', 'Popescu'],
  'address.phonePlaceholder': ['(555) 123-4567', '030 1234567', '6 12 34 56 78', '612 345 678', '512 345 678', '712 345 678'],
  'address.streetPlaceholder': ['123 Main St', 'Musterstraße 123', '123 Rue Principale', 'Calle Principal 123', 'ul. Kwiatowa 12A', 'Strada Florilor nr. 12A'],
  'address.aptPlaceholder': ['Apt 4B', 'Whg. 4B', 'Appt 4B', 'Depto 4B', 'm. 8', 'Bl. B2, sc. A, ap. 8'],
  'address.cityPlaceholder': ['New York', 'Berlin', 'Paris', 'Madrid', 'Warszawa', 'București'],
  'address.zipPlaceholder': ['10001', '10115', '75001', '28001', '00-001', '010011'],
};

const checkoutFields: Catalog = {
  'checkout.contactInfo': ['Contact Information', 'Kontaktinformationen', 'Informations de contact', 'Información de contacto', 'Dane kontaktowe', 'Date de contact'],
  'checkout.shippingAddress': ['Shipping Address', 'Lieferadresse', 'Adresse de livraison', 'Dirección de envío', 'Adres dostawy', 'Adresă de livrare'],
  'checkout.emailLabel': ['Email', 'E-Mail', 'E-mail', 'Correo electrónico', 'E-mail', 'E-mail'],
  'checkout.firstNameLabel': ['First Name', 'Vorname', 'Prénom', 'Nombre', 'Imię', 'Prenume'],
  'checkout.lastNameLabel': ['Last Name', 'Nachname', 'Nom', 'Apellido', 'Nazwisko', 'Nume'],
  'checkout.phoneLabel': ['Phone *', 'Telefon *', 'Téléphone *', 'Teléfono *', 'Telefon *', 'Telefon *'],
  'checkout.addressLabel': ['Address', 'Adresse', 'Adresse', 'Dirección', 'Adres', 'Adresă'],
  'checkout.aptLabel': ['Apartment, suite, etc. (optional)', 'Wohnung, Suite usw. (optional)', 'Appartement, suite, etc. (optionnel)', 'Apartamento, suite, etc. (opcional)', 'Numer mieszkania, klatka itp. (opcjonalnie)', 'Bloc, scară, apartament (opțional)'],
  'checkout.cityLabel': ['City', 'Stadt', 'Ville', 'Ciudad', 'Miejscowość', 'Localitate'],
  'checkout.stateLabel': ['State / Province', 'Bundesland / Provinz', 'Région / Province', 'Estado / Provincia', 'Województwo', 'Județ'],
  'checkout.postalCodeLabel': ['Postal Code', 'Postleitzahl', 'Code postal', 'Código postal', 'Kod pocztowy', 'Cod poștal'],
  'checkout.countryLabel': ['Country', 'Land', 'Pays', 'País', 'Kraj', 'Țară'],
};

const orderSummary: Catalog = {
  'orderSummary.emptyState': ['Please select a product above', 'Bitte wählen Sie oben ein Produkt aus', 'Veuillez sélectionner un produit ci-dessus', 'Por favor seleccione un producto arriba', 'Wybierz produkt powyżej', 'Alege un produs de mai sus'],
  'orderSummary.qty': ['Qty:', 'Menge:', 'Qté :', 'Cant:', 'Ilość:', 'Cant.:'],
  'orderSummary.subtotal': ['Subtotal', 'Zwischensumme', 'Sous-total', 'Subtotal', 'Suma częściowa', 'Subtotal'],
  'orderSummary.discount': ['Discount', 'Rabatt', 'Réduction', 'Descuento', 'Rabat', 'Reducere'],
  'orderSummary.shipping': ['Shipping', 'Versand', 'Livraison', 'Envío', 'Dostawa', 'Livrare'],
  'orderSummary.shippingNote': ['Calculated at next step', 'Wird im nächsten Schritt berechnet', 'Calculé à l\'étape suivante', 'Calculado en el siguiente paso', 'Obliczana w następnym kroku', 'Calculată la pasul următor'],
  'orderSummary.total': ['Total', 'Gesamt', 'Total', 'Total', 'Razem', 'Total'],
  'orderSummary.couponPlaceholder': ['Coupon code', 'Gutscheincode', 'Code promo', 'Código de cupón', 'Kod rabatowy', 'Cod de reducere'],
  'orderSummary.apply': ['Apply', 'Einlösen', 'Appliquer', 'Aplicar', 'Zastosuj', 'Aplică'],
  'orderSummary.invalidCoupon': ['Invalid coupon code', 'Ungültiger Gutscheincode', 'Code promo invalide', 'Código de cupón inválido', 'Nieprawidłowy kod rabatowy', 'Cod de reducere invalid'],
  'orderSummary.couponFailed': ['Failed to apply coupon', 'Gutschein konnte nicht eingelöst werden', 'Impossible d\'appliquer le code promo', 'No se pudo aplicar el cupón', 'Nie udało się zastosować kodu rabatowego', 'Codul de reducere nu a putut fi aplicat'],
  'orderSummary.secure': ['Secure', 'Sicher', 'Sécurisé', 'Seguro', 'Bezpiecznie', 'Securizat'],
  'orderSummary.freeShipping': ['Free Shipping', 'Kostenloser Versand', 'Livraison gratuite', 'Envío gratis', 'Darmowa dostawa', 'Livrare gratuită'],
  'orderSummary.moneyBack': ['Money Back', 'Geld zurück', 'Satisfait ou remboursé', 'Garantía de devolución', 'Zwrot pieniędzy', 'Banii înapoi'],
};

const payment: Catalog = {
  'payment.loading': ['Loading payment options...', 'Zahlungsoptionen werden geladen...', 'Chargement des options de paiement...', 'Cargando opciones de pago...', 'Ładowanie metod płatności...', 'Se încarcă opțiunile de plată...'],
  'payment.notConfiguredTitle': ['Payment Not Configured', 'Zahlung nicht konfiguriert', 'Paiement non configuré', 'Pago no configurado', 'Płatności nie są skonfigurowane', 'Plata nu este configurată'],
  'payment.notConfiguredMessage': ['Payment methods have not been set up for this store. Please contact the store administrator.', 'Für diesen Shop wurden keine Zahlungsmethoden eingerichtet. Bitte kontaktieren Sie den Shop-Administrator.', 'Les méthodes de paiement n\'ont pas été configurées pour cette boutique. Veuillez contacter l\'administrateur.', 'Los métodos de pago no han sido configurados para esta tienda. Por favor contacte al administrador.', 'Metody płatności nie zostały skonfigurowane dla tego sklepu. Skontaktuj się z administratorem sklepu.', 'Metodele de plată nu au fost configurate pentru acest magazin. Te rugăm să contactezi administratorul magazinului.'],
  'payment.sslBadge': ['256-bit SSL', '256-Bit SSL', 'SSL 256 bits', 'SSL de 256 bits', 'SSL 256-bit', 'SSL pe 256 de biți'],
  'payment.pciBadge': ['PCI Compliant', 'PCI-konform', 'Conforme PCI', 'Compatible con PCI', 'Zgodność z PCI', 'Conform PCI'],
  'payment.secureCheckout': ['Secure Checkout', 'Sicherer Checkout', 'Paiement sécurisé', 'Pago seguro', 'Bezpieczne zamówienie', 'Finalizare comandă securizată'],
  'paymentTabs.card': ['Card', 'Karte', 'Carte', 'Tarjeta', 'Karta', 'Card'],
};

const paypalCard: Catalog = {
  'paypalCard.cardNumberLabel': ['Card Number *', 'Kartennummer *', 'Numéro de carte *', 'Número de tarjeta *', 'Numer karty *', 'Numărul cardului *'],
  'paypalCard.expirationLabel': ['Expiration *', 'Ablaufdatum *', 'Expiration *', 'Vencimiento *', 'Data ważności *', 'Data expirării *'],
  'paypalCard.cvvLabel': ['CVV *', 'CVV *', 'CVV *', 'CVV *', 'CVV *', 'CVV *'],
  'paypalCard.loadingPayment': ['Loading secure payment...', 'Sichere Zahlung wird geladen...', 'Chargement du paiement sécurisé...', 'Cargando pago seguro...', 'Ładowanie bezpiecznej płatności...', 'Se încarcă plata securizată...'],
  'paypalCard.retrying': ['Retrying payment form...', 'Zahlungsformular wird erneut geladen...', 'Nouvelle tentative de chargement...', 'Reintentando formulario de pago...', 'Ponowne ładowanie formularza płatności...', 'Se reîncarcă formularul de plată...'],
  'paypalCard.processing': ['Processing...', 'Verarbeitung...', 'Traitement...', 'Procesando...', 'Przetwarzanie...', 'Se procesează...'],
  'paypalCard.notAvailable': ['Card payments not available', 'Kartenzahlung nicht verfügbar', 'Paiement par carte non disponible', 'Pago con tarjeta no disponible', 'Płatności kartą są niedostępne', 'Plata cu cardul nu este disponibilă'],
  'paypalCard.loadFailed': ['Failed to load payment form', 'Zahlungsformular konnte nicht geladen werden', 'Impossible de charger le formulaire de paiement', 'No se pudo cargar el formulario de pago', 'Nie udało się załadować formularza płatności', 'Formularul de plată nu a putut fi încărcat'],
  'paypalCard.retry': ['Try again', 'Erneut versuchen', 'Réessayer', 'Reintentar', 'Spróbuj ponownie', 'Încearcă din nou'],
  'paypalCard.refreshPage': ['Payment form failed to load. Please refresh the page.', 'Zahlungsformular konnte nicht geladen werden. Bitte aktualisieren Sie die Seite.', 'Le formulaire de paiement n\'a pas pu être chargé. Veuillez actualiser la page.', 'El formulario de pago no se pudo cargar. Por favor actualice la página.', 'Nie udało się załadować formularza płatności. Odśwież stronę.', 'Formularul de plată nu a putut fi încărcat. Te rugăm să reîncarci pagina.'],
  'paypalCard.notReady': ['Payment form not ready', 'Zahlungsformular nicht bereit', 'Le formulaire de paiement n\'est pas prêt', 'El formulario de pago no está listo', 'Formularz płatności nie jest gotowy', 'Formularul de plată nu este pregătit'],
  'paypalCard.poweredBy': ['Powered by', 'Bereitgestellt von', 'Fourni par', 'Desarrollado por', 'Obsługiwane przez', 'Oferit de'],
  'paypalCard.secureCheckout': ['🔒 Secure checkout', '🔒 Sicherer Checkout', '🔒 Paiement sécurisé', '🔒 Pago seguro', '🔒 Bezpieczne zamówienie', '🔒 Finalizare comandă securizată'],
};

const productSelector: Catalog = {
  'productSelector.noProducts': ['No products configured', 'Keine Produkte konfiguriert', 'Aucun produit configuré', 'No hay productos configurados', 'Brak skonfigurowanych produktów', 'Niciun produs configurat'],
  'productSelector.noProductsHint': ['Click "Select Products" in the editor panel to add products', 'Klicken Sie im Editor auf "Produkte auswählen", um Produkte hinzuzufügen', 'Cliquez sur « Sélectionner des produits » dans le panneau de l\'éditeur pour ajouter des produits', 'Haga clic en "Seleccionar productos" en el panel del editor para agregar productos', 'Kliknij „Select Products” w panelu edytora, aby dodać produkty', 'Apasă „Select Products” în panoul editorului pentru a adăuga produse'],
  'productSelector.percentOff': ['{pct}% OFF', '{pct} % RABATT', '{pct} % DE RÉDUCTION', '{pct} % DE DESCUENTO', '-{pct}%', '-{pct}%'],
  'productSelector.totalPrice': ['Total Price:', 'Gesamtpreis:', 'Prix total :', 'Precio total:', 'Cena łączna:', 'Preț total:'],
  'productSelector.perEach': ['/ea', '/Stk.', '/unité', '/u.', '/szt.', '/buc.'],
  'productSelector.originalPrice': ['orig: {price}', 'statt {price}', 'au lieu de {price}', 'antes {price}', 'zamiast {price}', 'în loc de {price}'],
  'productSelector.mostPopular': ['Most Popular', 'Beliebteste', 'Le plus populaire', 'Más popular', 'Najpopularniejszy', 'Cel mai popular'],
  'productSelector.loadingPrices': ['Loading prices...', 'Preise werden geladen...', 'Chargement des prix...', 'Cargando precios...', 'Ładowanie cen...', 'Se încarcă prețurile...'],
};

const expressCheckout: Catalog = {
  'expressCheckout.loadingPayPal': ['Loading PayPal...', 'PayPal wird geladen...', 'Chargement de PayPal...', 'Cargando PayPal...', 'Ładowanie PayPal...', 'Se încarcă PayPal...'],
  'expressCheckout.retryingPayPal': ['Retrying PayPal...', 'PayPal wird erneut versucht...', 'Nouvelle tentative PayPal...', 'Reintentando PayPal...', 'Ponowne ładowanie PayPal...', 'Se reîncearcă PayPal...'],
  'expressCheckout.sdkFailed': ['PayPal SDK failed to load. Please refresh the page.', 'PayPal SDK konnte nicht geladen werden. Bitte aktualisieren Sie die Seite.', 'Le SDK PayPal n\'a pas pu être chargé. Veuillez actualiser la page.', 'El SDK de PayPal no se pudo cargar. Por favor actualice la página.', 'Nie udało się załadować PayPal. Odśwież stronę.', 'PayPal nu a putut fi încărcat. Te rugăm să reîncarci pagina.'],
  'expressCheckout.checkoutFailed': ['PayPal checkout failed. Please try again.', 'PayPal-Checkout fehlgeschlagen. Bitte versuchen Sie es erneut.', 'Le paiement PayPal a échoué. Veuillez réessayer.', 'El pago con PayPal falló. Por favor intente nuevamente.', 'Płatność PayPal nie powiodła się. Spróbuj ponownie.', 'Plata cu PayPal a eșuat. Te rugăm să încerci din nou.'],
  'expressCheckout.orPayWithCreditCard': ['Or Pay With Credit Card', 'Oder mit Kreditkarte bezahlen', 'Ou payer par carte de crédit', 'O pagar con tarjeta de crédito', 'Lub zapłać kartą', 'Sau plătește cu cardul'],
};

const orderTracking: Catalog = {
  'orderTracking.searching': ['Searching...', 'Suche...', 'Recherche...', 'Buscando...', 'Wyszukiwanie...', 'Se caută...'],
  'orderTracking.contactSupport': ['Contact Support', 'Support kontaktieren', 'Contacter le support', 'Contactar soporte', 'Skontaktuj się z obsługą', 'Contactează asistența'],
  'orderTracking.foundOrders': ['Found {count} order(s)', '{count} Bestellung(en) gefunden', '{count} commande(s) trouvée(s)', '{count} pedido(s) encontrado(s)', 'Znalezione zamówienia: {count}', 'Comenzi găsite: {count}'],
  'orderTracking.connectionError': ['Unable to connect. Please try again later.', 'Verbindung nicht möglich. Bitte versuchen Sie es später erneut.', 'Connexion impossible. Veuillez réessayer plus tard.', 'No se pudo conectar. Por favor intente más tarde.', 'Nie można się połączyć. Spróbuj ponownie później.', 'Nu se poate realiza conexiunea. Te rugăm să încerci mai târziu.'],
};

const orderCard: Catalog = {
  'orderCard.paymentPending': ['Payment Pending', 'Zahlung ausstehend', 'Paiement en attente', 'Pago pendiente', 'Oczekuje na płatność', 'Plată în așteptare'],
  'orderCard.orderConfirmed': ['Order Confirmed', 'Bestellung bestätigt', 'Commande confirmée', 'Pedido confirmado', 'Zamówienie potwierdzone', 'Comandă confirmată'],
  'orderCard.shipped': ['Shipped', 'Versendet', 'Expédiée', 'Enviado', 'Wysłane', 'Expediată'],
  'orderCard.delivered': ['Delivered', 'Zugestellt', 'Livrée', 'Entregado', 'Dostarczone', 'Livrată'],
  'orderCard.refunded': ['Refunded', 'Erstattet', 'Remboursée', 'Reembolsado', 'Zwrócone', 'Rambursată'],
  'orderCard.partiallyRefunded': ['Partially Refunded', 'Teilweise erstattet', 'Partiellement remboursée', 'Parcialmente reembolsado', 'Częściowo zwrócone', 'Rambursată parțial'],
  'orderCard.trackPackage': ['Track Package', 'Paket verfolgen', 'Suivre le colis', 'Rastrear paquete', 'Śledź przesyłkę', 'Urmărește coletul'],
  'orderCard.items': ['Items', 'Artikel', 'Articles', 'Artículos', 'Produkty', 'Produse'],
  'orderCard.qty': ['Qty:', 'Menge:', 'Qté :', 'Cant:', 'Ilość:', 'Cant.:'],
  'orderCard.shippingAddress': ['Shipping Address', 'Lieferadresse', 'Adresse de livraison', 'Dirección de envío', 'Adres dostawy', 'Adresă de livrare'],
  'orderCard.totalPaid': ['Total Paid', 'Gesamtbetrag', 'Total payé', 'Total pagado', 'Zapłacono łącznie', 'Total plătit'],
};

const shipment: Catalog = {
  'shipment.labelPrinted': ['Label Printed', 'Etikett gedruckt', 'Étiquette imprimée', 'Etiqueta impresa', 'Etykieta wydrukowana', 'Etichetă tipărită'],
  'shipment.labelPurchased': ['Label Purchased', 'Etikett gekauft', 'Étiquette achetée', 'Etiqueta comprada', 'Etykieta zakupiona', 'Etichetă achiziționată'],
  'shipment.attemptedDelivery': ['Delivery Attempted', 'Zustellung versucht', 'Tentative de livraison', 'Intento de entrega', 'Próba doręczenia', 'Încercare de livrare'],
  'shipment.readyForPickup': ['Ready for Pickup', 'Zur Abholung bereit', 'Prêt pour le retrait', 'Listo para recoger', 'Gotowe do odbioru', 'Gata de ridicare'],
  'shipment.confirmed': ['Shipment Confirmed', 'Sendung bestätigt', 'Expédition confirmée', 'Envío confirmado', 'Wysyłka potwierdzona', 'Expediere confirmată'],
  'shipment.inTransit': ['In Transit', 'Unterwegs', 'En transit', 'En tránsito', 'W drodze', 'În tranzit'],
  'shipment.outForDelivery': ['Out for Delivery', 'In Zustellung', 'En cours de livraison', 'En camino de entrega', 'W doręczeniu', 'În curs de livrare'],
  'shipment.delivered': ['Delivered', 'Zugestellt', 'Livré', 'Entregado', 'Dostarczono', 'Livrat'],
  'shipment.failure': ['Delivery Failed', 'Zustellung fehlgeschlagen', 'Échec de livraison', 'Entrega fallida', 'Doręczenie nieudane', 'Livrare eșuată'],
  'shipment.pending': ['Processing', 'In Bearbeitung', 'En cours de traitement', 'En proceso', 'W realizacji', 'În procesare'],
  'shipment.open': ['Shipped', 'Versendet', 'Expédié', 'Enviado', 'Wysłano', 'Expediat'],
  'shipment.success': ['Delivered', 'Zugestellt', 'Livré', 'Entregado', 'Dostarczono', 'Livrat'],
};

const orderDetails: Catalog = {
  'orderDetails.orderReceived': ['Order Received!', 'Bestellung eingegangen!', 'Commande reçue !', '¡Pedido recibido!', 'Zamówienie przyjęte!', 'Comandă primită!'],
  'orderDetails.pendingSubtitle': ['Thank you for your purchase. Your order has been received and payment is being processed.', 'Vielen Dank für Ihren Einkauf. Ihre Bestellung ist eingegangen und die Zahlung wird bearbeitet.', 'Merci pour votre achat. Votre commande a été reçue et le paiement est en cours de traitement.', 'Gracias por su compra. Su pedido ha sido recibido y el pago está siendo procesado.', 'Dziękujemy za zakup. Twoje zamówienie zostało przyjęte, a płatność jest przetwarzana.', 'Îți mulțumim pentru cumpărătură. Comanda ta a fost primită, iar plata este în curs de procesare.'],
  'orderDetails.paymentProcessing': ['Payment Processing', 'Zahlung wird verarbeitet', 'Traitement du paiement', 'Procesando pago', 'Przetwarzanie płatności', 'Plată în procesare'],
  'orderDetails.orderNotFound': ['Order not found', 'Bestellung nicht gefunden', 'Commande introuvable', 'Pedido no encontrado', 'Nie znaleziono zamówienia', 'Comanda nu a fost găsită'],
  'orderDetails.orderNumber': ['Order Number:', 'Bestellnummer:', 'Numéro de commande :', 'Número de pedido:', 'Numer zamówienia:', 'Numărul comenzii:'],
  'orderDetails.date': ['Date:', 'Datum:', 'Date :', 'Fecha:', 'Data:', 'Data:'],
  'orderDetails.itemsOrdered': ['Items Ordered', 'Bestellte Artikel', 'Articles commandés', 'Artículos pedidos', 'Zamówione produkty', 'Produse comandate'],
  'orderDetails.qty': ['Qty:', 'Menge:', 'Qté :', 'Cant:', 'Ilość:', 'Cant.:'],
  'orderDetails.subtotal': ['Subtotal', 'Zwischensumme', 'Sous-total', 'Subtotal', 'Suma częściowa', 'Subtotal'],
  'orderDetails.shipping': ['Shipping', 'Versand', 'Livraison', 'Envío', 'Dostawa', 'Livrare'],
  'orderDetails.free': ['FREE', 'KOSTENLOS', 'GRATUIT', 'GRATIS', 'GRATIS', 'GRATUIT'],
  'orderDetails.discount': ['Discount', 'Rabatt', 'Réduction', 'Descuento', 'Rabat', 'Reducere'],
  'orderDetails.tax': ['Tax', 'Steuern', 'Taxes', 'Impuestos', 'Podatek', 'Taxe'],
  'orderDetails.taxIncluded': ['Included', 'Inklusive', 'Incluses', 'Incluidos', 'W cenie', 'Incluse'],
  'orderDetails.total': ['Total', 'Gesamt', 'Total', 'Total', 'Razem', 'Total'],
  'orderDetails.totalPaid': ['Total paid', 'Gesamt bezahlt', 'Total payé', 'Total pagado', 'Zapłacono łącznie', 'Total plătit'],
  'orderDetails.order': ['Order', 'Bestellung', 'Commande', 'Pedido', 'Zamówienie', 'Comanda'],
  'orderDetails.item': ['item', 'Artikel', 'article', 'artículo', 'produkt', 'produs'],
  'orderDetails.items': ['items', 'Artikel', 'articles', 'artículos', 'produkty', 'produse'],
  'orderDetails.shippingTo': ['Shipping to', 'Lieferung an', 'Livraison à', 'Envío a', 'Dostawa do', 'Livrare către'],
  'orderDetails.paymentDelivery': ['Payment · delivery', 'Zahlung · Lieferung', 'Paiement · livraison', 'Pago · entrega', 'Płatność · dostawa', 'Plată · livrare'],
  'orderDetails.shippingAddress': ['Shipping Address', 'Lieferadresse', 'Adresse de livraison', 'Dirección de envío', 'Adres dostawy', 'Adresă de livrare'],
  'orderDetails.billingAddress': ['Billing Address', 'Rechnungsadresse', 'Adresse de facturation', 'Dirección de facturación', 'Adres rozliczeniowy', 'Adresă de facturare'],
  'orderDetails.paymentMethod': ['Payment Method', 'Zahlungsmethode', 'Mode de paiement', 'Método de pago', 'Metoda płatności', 'Metodă de plată'],
  'orderDetails.creditCard': ['Credit Card', 'Kreditkarte', 'Carte de crédit', 'Tarjeta de crédito', 'Karta płatnicza', 'Card de credit'],
  'orderDetails.shareOn': ['Share on {platform}', 'Auf {platform} teilen', 'Partager sur {platform}', 'Compartir en {platform}', 'Udostępnij na {platform}', 'Distribuie pe {platform}'],
};

const addToOrder: Catalog = {
  'addToOrder.missingOrderInfo': ['Missing order information', 'Bestellinformationen fehlen', 'Informations de commande manquantes', 'Falta información del pedido', 'Brak informacji o zamówieniu', 'Lipsesc informațiile despre comandă'],
  'addToOrder.noProductSelected': ['No product selected', 'Kein Produkt ausgewählt', 'Aucun produit sélectionné', 'Ningún producto seleccionado', 'Nie wybrano produktu', 'Niciun produs selectat'],
  'addToOrder.failedToAdd': ['Failed to add to order', 'Hinzufügen zur Bestellung fehlgeschlagen', 'Impossible d\'ajouter à la commande', 'Error al agregar al pedido', 'Nie udało się dodać do zamówienia', 'Nu s-a putut adăuga la comandă'],
  'addToOrder.failedToProcess': ['Failed to process upsell', 'Upsell konnte nicht verarbeitet werden', 'Impossible de traiter l\'offre', 'Error al procesar la oferta', 'Nie udało się przetworzyć oferty', 'Oferta nu a putut fi procesată'],
};

const misc: Catalog = {
  'reviews.starRating': ['{rating} Star Rating', '{rating}-Sterne-Bewertung', 'Note {rating} étoiles', 'Calificación de {rating} estrellas', 'Ocena {rating} gwiazdek', 'Evaluare de {rating} stele'],
  'reviews.verifiedBuyer': ['Verified Buyer', 'Verifizierter Käufer', 'Acheteur vérifié', 'Comprador verificado', 'Zweryfikowany kupujący', 'Cumpărător verificat'],
  'richText.lastUpdated': ['Last updated:', 'Zuletzt aktualisiert:', 'Dernière mise à jour :', 'Última actualización:', 'Ostatnia aktualizacja:', 'Ultima actualizare:'],
};

const validation: Catalog = {
  'validation.fieldFullName': ['Full Name', 'Vollständiger Name', 'Nom complet', 'Nombre completo', 'Imię i nazwisko', 'Nume complet'],
  'validation.fieldRequired': ['This field is required', 'Dieses Feld ist erforderlich', 'Ce champ est obligatoire', 'Este campo es obligatorio', 'To pole jest wymagane', 'Acest câmp este obligatoriu'],
  'validation.poBoxNotAllowed': ['PO Box addresses are not allowed', 'Postfachadressen sind nicht zulässig', 'Les boîtes postales ne sont pas autorisées', 'No se permiten apartados postales', 'Adresy skrytek pocztowych są niedozwolone', 'Adresele de căsuță poștală nu sunt permise'],
  'validation.invalidEmailInline': ['Please enter a valid email address', 'Bitte geben Sie eine gültige E-Mail-Adresse ein', 'Veuillez saisir une adresse e-mail valide', 'Por favor ingrese un correo electrónico válido', 'Wpisz poprawny adres e-mail', 'Introdu o adresă de e-mail validă'],
  'validation.invalidEmail': ['Please enter a valid email address.', 'Bitte geben Sie eine gültige E-Mail-Adresse ein.', 'Veuillez saisir une adresse e-mail valide.', 'Por favor ingrese un correo electrónico válido.', 'Wpisz poprawny adres e-mail.', 'Introdu o adresă de e-mail validă.'],
  'validation.fillShippingFields': ['Please fill in all required shipping fields.', 'Bitte füllen Sie alle erforderlichen Lieferfelder aus.', 'Veuillez remplir tous les champs de livraison obligatoires.', 'Por favor complete todos los campos de envío obligatorios.', 'Uzupełnij wszystkie wymagane pola dostawy.', 'Completează toate câmpurile obligatorii pentru livrare.'],
  'validation.fillIn': ['Please fill in: {fields}', 'Bitte ausfüllen: {fields}', 'Veuillez remplir : {fields}', 'Por favor complete: {fields}', 'Uzupełnij: {fields}', 'Completează: {fields}'],
  'validation.poBox': ['PO Box addresses are not accepted. Please enter a street address.', 'Postfachadressen werden nicht akzeptiert. Bitte geben Sie eine Straßenadresse ein.', 'Les boîtes postales ne sont pas acceptées. Veuillez saisir une adresse de livraison.', 'No se aceptan apartados postales. Por favor ingrese una dirección de calle.', 'Adresy skrytek pocztowych nie są akceptowane. Podaj adres z ulicą.', 'Adresele de căsuță poștală nu sunt acceptate. Introdu o adresă cu stradă.'],
  'validation.fieldEmail': ['Email', 'E-Mail', 'E-mail', 'Correo electrónico', 'E-mail', 'E-mail'],
  'validation.fieldFirstName': ['First Name', 'Vorname', 'Prénom', 'Nombre', 'Imię', 'Prenume'],
  'validation.fieldLastName': ['Last Name', 'Nachname', 'Nom', 'Apellido', 'Nazwisko', 'Nume'],
  'validation.fieldPhone': ['Phone', 'Telefon', 'Téléphone', 'Teléfono', 'Telefon', 'Telefon'],
  'validation.fieldAddress': ['Address', 'Adresse', 'Adresse', 'Dirección', 'Adres', 'Adresă'],
  'validation.fieldCity': ['City', 'Stadt', 'Ville', 'Ciudad', 'Miejscowość', 'Localitate'],
  'validation.fieldPostalCode': ['Postal Code', 'Postleitzahl', 'Code postal', 'Código postal', 'Kod pocztowy', 'Cod poștal'],
  'validation.fieldState': ['State', 'Bundesland', 'État / Province', 'Estado', 'Województwo', 'Județ'],
};

const paymentErrors: Catalog = {
  'payment.currencyNotSupported': ['This payment method does not support the selected currency.', 'Diese Zahlungsmethode unterstützt die ausgewählte Währung nicht.', 'Ce mode de paiement ne prend pas en charge la devise sélectionnée.', 'Este método de pago no admite la moneda seleccionada.', 'Ta metoda płatności nie obsługuje wybranej waluty.', 'Această metodă de plată nu acceptă moneda selectată.'],
  'payment.failedTryAgain': ['Payment failed. Please try again.', 'Zahlung fehlgeschlagen. Bitte versuchen Sie es erneut.', 'Le paiement a échoué. Veuillez réessayer.', 'El pago falló. Por favor intente nuevamente.', 'Płatność nie powiodła się. Spróbuj ponownie.', 'Plata a eșuat. Te rugăm să încerci din nou.'],
  'payment.failedTryAnotherCard': ['Payment failed. Please try another card.', 'Zahlung fehlgeschlagen. Bitte versuchen Sie es mit einer anderen Karte.', 'Le paiement a échoué. Veuillez essayer une autre carte.', 'El pago falló. Por favor intente con otra tarjeta.', 'Płatność nie powiodła się. Spróbuj użyć innej karty.', 'Plata a eșuat. Te rugăm să încerci alt card.'],
  'payment.failedAfterAuth': ['Payment failed after authentication.', 'Die Zahlung ist nach der Authentifizierung fehlgeschlagen.', 'Le paiement a échoué après l\'authentification.', 'El pago falló después de la autenticación.', 'Płatność nie powiodła się po uwierzytelnieniu.', 'Plata a eșuat după autentificare.'],
  'payment.notCompleted': ['Payment was not completed. Please try again.', 'Die Zahlung wurde nicht abgeschlossen. Bitte versuchen Sie es erneut.', 'Le paiement n\'a pas été finalisé. Veuillez réessayer.', 'El pago no se completó. Por favor intente nuevamente.', 'Płatność nie została dokończona. Spróbuj ponownie.', 'Plata nu a fost finalizată. Te rugăm să încerci din nou.'],
  'payment.notCompletedOrOtherCard': ['Payment was not completed. Please try again or use another card.', 'Die Zahlung wurde nicht abgeschlossen. Bitte versuchen Sie es erneut oder verwenden Sie eine andere Karte.', 'Le paiement n\'a pas été finalisé. Veuillez réessayer ou utiliser une autre carte.', 'El pago no se completó. Por favor intente nuevamente o use otra tarjeta.', 'Płatność nie została dokończona. Spróbuj ponownie lub użyj innej karty.', 'Plata nu a fost finalizată. Te rugăm să încerci din nou sau să folosești alt card.'],
  'payment.couldNotStart': ['Could not start your payment. Please refresh and try again.', 'Ihre Zahlung konnte nicht gestartet werden. Bitte aktualisieren Sie die Seite und versuchen Sie es erneut.', 'Impossible de démarrer votre paiement. Veuillez actualiser la page et réessayer.', 'No se pudo iniciar su pago. Por favor actualice la página e intente nuevamente.', 'Nie udało się rozpocząć płatności. Odśwież stronę i spróbuj ponownie.', 'Plata nu a putut fi inițiată. Te rugăm să reîncarci pagina și să încerci din nou.'],
  'payment.stripeNotConfigured': ['Stripe is not configured.', 'Stripe ist nicht konfiguriert.', 'Stripe n\'est pas configuré.', 'Stripe no está configurado.', 'Stripe nie jest skonfigurowany.', 'Stripe nu este configurat.'],
  'payment.cardInitFailed': ['Failed to initialize card form.', 'Das Kartenformular konnte nicht initialisiert werden.', 'Impossible d\'initialiser le formulaire de carte.', 'No se pudo inicializar el formulario de tarjeta.', 'Nie udało się zainicjować formularza karty.', 'Formularul cardului nu a putut fi inițializat.'],
  'payment.cardFormLoadFailed': ['Card form failed to load. Please refresh the page.', 'Das Kartenformular konnte nicht geladen werden. Bitte aktualisieren Sie die Seite.', 'Le formulaire de carte n\'a pas pu être chargé. Veuillez actualiser la page.', 'El formulario de tarjeta no se pudo cargar. Por favor actualice la página.', 'Nie udało się załadować formularza karty. Odśwież stronę.', 'Formularul cardului nu a putut fi încărcat. Te rugăm să reîncarci pagina.'],
  'payment.cardFormNotReady': ['Card form not ready. Please wait.', 'Das Kartenformular ist noch nicht bereit. Bitte warten Sie.', 'Le formulaire de carte n\'est pas prêt. Veuillez patienter.', 'El formulario de tarjeta no está listo. Por favor espere.', 'Formularz karty nie jest gotowy. Poczekaj chwilę.', 'Formularul cardului nu este pregătit. Te rugăm să aștepți.'],
  'payment.cardValidationFailed': ['Card validation failed.', 'Die Kartenprüfung ist fehlgeschlagen.', 'La validation de la carte a échoué.', 'La validación de la tarjeta falló.', 'Weryfikacja karty nie powiodła się.', 'Validarea cardului a eșuat.'],
  'payment.authFailed': ['3DS authentication failed.', 'Die 3DS-Authentifizierung ist fehlgeschlagen.', 'L\'authentification 3DS a échoué.', 'La autenticación 3DS falló.', 'Uwierzytelnianie 3DS nie powiodło się.', 'Autentificarea 3DS a eșuat.'],
  'payment.orderStartFailed': ['Could not start your order. The item may be unavailable. Please refresh and try again.', 'Ihre Bestellung konnte nicht gestartet werden. Der Artikel ist möglicherweise nicht verfügbar. Bitte aktualisieren Sie die Seite und versuchen Sie es erneut.', 'Impossible de démarrer votre commande. L\'article est peut-être indisponible. Veuillez actualiser la page et réessayer.', 'No se pudo iniciar su pedido. Es posible que el artículo no esté disponible. Por favor actualice la página e intente nuevamente.', 'Nie udało się rozpocząć zamówienia. Produkt może być niedostępny. Odśwież stronę i spróbuj ponownie.', 'Comanda nu a putut fi inițiată. Este posibil ca produsul să nu fie disponibil. Te rugăm să reîncarci pagina și să încerci din nou.'],
  'payment.creditCardPayments': ['Credit card payments', 'Kreditkartenzahlungen', 'Paiements par carte de crédit', 'Pagos con tarjeta de crédito', 'Płatności kartą', 'Plăți cu cardul'],
  'payment.paypalInstruction': ['Click the PayPal button below to complete your payment securely.', 'Klicken Sie auf die PayPal-Schaltfläche unten, um Ihre Zahlung sicher abzuschließen.', 'Cliquez sur le bouton PayPal ci-dessous pour finaliser votre paiement en toute sécurité.', 'Haga clic en el botón de PayPal a continuación para completar su pago de forma segura.', 'Kliknij przycisk PayPal poniżej, aby bezpiecznie dokończyć płatność.', 'Apasă butonul PayPal de mai jos pentru a finaliza plata în siguranță.'],
  'payment.paypalLoadFailed': ['Failed to load PayPal. Please try again.', 'PayPal konnte nicht geladen werden. Bitte versuchen Sie es erneut.', 'Impossible de charger PayPal. Veuillez réessayer.', 'No se pudo cargar PayPal. Por favor intente nuevamente.', 'Nie udało się załadować PayPal. Spróbuj ponownie.', 'PayPal nu a putut fi încărcat. Te rugăm să încerci din nou.'],
  'payment.securePayment': ['🔒 Secure payment', '🔒 Sichere Zahlung', '🔒 Paiement sécurisé', '🔒 Pago seguro', '🔒 Bezpieczna płatność', '🔒 Plată securizată'],
  'payment.buyerProtectionIncluded': ['Buyer protection included', 'Käuferschutz inklusive', 'Protection acheteur incluse', 'Protección al comprador incluida', 'Ochrona kupującego w cenie', 'Protecția cumpărătorului inclusă'],
  'payment.buyerProtection': ['Buyer Protection', 'Käuferschutz', 'Protection acheteur', 'Protección al comprador', 'Ochrona kupującego', 'Protecția cumpărătorului'],
};

const checkoutMessages: Catalog = {
  'checkout.processingOrder': ['Processing your order…', 'Ihre Bestellung wird verarbeitet…', 'Traitement de votre commande…', 'Procesando su pedido…', 'Przetwarzanie zamówienia…', 'Comanda ta este în procesare…'],
  'checkout.chooseProduct': ['Please choose a product before continuing to payment.', 'Bitte wählen Sie ein Produkt aus, bevor Sie zur Zahlung fortfahren.', 'Veuillez choisir un produit avant de passer au paiement.', 'Por favor elija un producto antes de continuar con el pago.', 'Wybierz produkt, zanim przejdziesz do płatności.', 'Alege un produs înainte de a continua cu plata.'],
  'orderLimit.reached': ['You have reached the order limit. You can view your previous order.', 'Sie haben das Bestelllimit erreicht. Sie können Ihre vorherige Bestellung ansehen.', 'Vous avez atteint la limite de commandes. Vous pouvez consulter votre commande précédente.', 'Ha alcanzado el límite de pedidos. Puede ver su pedido anterior.', 'Osiągnięto limit zamówień. Możesz zobaczyć swoje poprzednie zamówienie.', 'Ai atins limita de comenzi. Îți poți vedea comanda anterioară.'],
  'orderLimit.reachedNoOrder': ['You have reached the order limit for now. Please try again later.', 'Sie haben das Bestelllimit vorerst erreicht. Bitte versuchen Sie es später erneut.', 'Vous avez atteint la limite de commandes pour le moment. Veuillez réessayer plus tard.', 'Ha alcanzado el límite de pedidos por ahora. Inténtelo de nuevo más tarde.', 'Osiągnięto na razie limit zamówień. Spróbuj ponownie później.', 'Ai atins deocamdată limita de comenzi. Te rugăm să încerci din nou mai târziu.'],
  'orderLimit.close': ['Close', 'Schließen', 'Fermer', 'Cerrar', 'Zamknij', 'Închide'],
  'orderLimit.viewOrder': ['View my order', 'Meine Bestellung ansehen', 'Voir ma commande', 'Ver mi pedido', 'Zobacz moje zamówienie', 'Vezi comanda mea'],
  'checkout.startFailed': ['We could not start your order. Please check the items and try again.', 'Wir konnten Ihre Bestellung nicht starten. Bitte überprüfen Sie die Artikel und versuchen Sie es erneut.', 'Nous n\'avons pas pu démarrer votre commande. Veuillez vérifier les articles et réessayer.', 'No pudimos iniciar su pedido. Por favor revise los artículos e intente nuevamente.', 'Nie udało się rozpocząć zamówienia. Sprawdź produkty i spróbuj ponownie.', 'Nu am putut iniția comanda. Verifică produsele și încearcă din nou.'],
  'checkout.productUnavailable': ['This product is not available for purchase.', 'Dieses Produkt ist nicht zum Kauf verfügbar.', 'Ce produit n\'est pas disponible à l\'achat.', 'Este producto no está disponible para su compra.', 'Ten produkt nie jest dostępny w sprzedaży.', 'Acest produs nu este disponibil pentru cumpărare.'],
  'checkout.mixedCurrencies': ['The items in your cart must use the same currency.', 'Die Artikel in Ihrem Warenkorb müssen dieselbe Währung verwenden.', 'Les articles de votre panier doivent utiliser la même devise.', 'Los artículos de su carrito deben usar la misma moneda.', 'Produkty w koszyku muszą mieć tę samą walutę.', 'Produsele din coș trebuie să folosească aceeași monedă.'],
  'checkout.priceChanged': ['Prices have changed. Please refresh the page and try again.', 'Die Preise haben sich geändert. Bitte aktualisieren Sie die Seite und versuchen Sie es erneut.', 'Les prix ont changé. Veuillez actualiser la page et réessayer.', 'Los precios han cambiado. Por favor actualice la página e intente nuevamente.', 'Ceny uległy zmianie. Odśwież stronę i spróbuj ponownie.', 'Prețurile s-au schimbat. Te rugăm să reîncarci pagina și să încerci din nou.'],
};

const coupon: Catalog = {
  'coupon.applied': ['Coupon Applied', 'Gutschein eingelöst', 'Code promo appliqué', 'Cupón aplicado', 'Kod rabatowy zastosowany', 'Cod de reducere aplicat'],
  'coupon.remove': ['Remove', 'Entfernen', 'Retirer', 'Quitar', 'Usuń', 'Elimină'],
  'coupon.removeTitle': ['Remove coupon', 'Gutschein entfernen', 'Retirer le code promo', 'Quitar cupón', 'Usuń kod rabatowy', 'Elimină codul de reducere'],
  'coupon.off': ['OFF', 'RABATT', 'DE RÉDUCTION', 'DE DESCUENTO', 'RABATU', 'REDUCERE'],
  'coupon.currencyUnsupported': ['This coupon is not available for the selected currency.', 'Dieser Gutschein ist für die ausgewählte Währung nicht verfügbar.', 'Ce code promo n\'est pas disponible pour la devise sélectionnée.', 'Este cupón no está disponible para la moneda seleccionada.', 'Ten kod rabatowy nie jest dostępny dla wybranej waluty.', 'Acest cod de reducere nu este disponibil pentru moneda selectată.'],
  'coupon.notActive': ['This coupon is not active.', 'Dieser Gutschein ist nicht aktiv.', 'Ce code promo n\'est pas actif.', 'Este cupón no está activo.', 'Ten kod rabatowy jest nieaktywny.', 'Acest cod de reducere nu este activ.'],
  'coupon.expired': ['This coupon has expired.', 'Dieser Gutschein ist abgelaufen.', 'Ce code promo a expiré.', 'Este cupón ha caducado.', 'Ten kod rabatowy wygasł.', 'Acest cod de reducere a expirat.'],
  'coupon.usageLimit': ['This coupon has reached its usage limit.', 'Dieser Gutschein hat sein Nutzungslimit erreicht.', 'Ce code promo a atteint sa limite d\'utilisation.', 'Este cupón ha alcanzado su límite de uso.', 'Ten kod rabatowy osiągnął limit użyć.', 'Acest cod de reducere a atins limita de utilizări.'],
  'coupon.minOrder': ['Order must be at least {amount}', 'Die Bestellung muss mindestens {amount} betragen', 'La commande doit être d\'au moins {amount}', 'El pedido debe ser de al menos {amount}', 'Minimalna wartość zamówienia to {amount}', 'Comanda trebuie să fie de cel puțin {amount}'],
  'coupon.minNotMet': ['Your order total is below the minimum for this coupon.', 'Ihr Bestellwert liegt unter dem Mindestbetrag für diesen Gutschein.', 'Le total de votre commande est inférieur au minimum requis pour ce code promo.', 'El total de su pedido es inferior al mínimo para este cupón.', 'Wartość zamówienia jest niższa niż minimum dla tego kodu rabatowego.', 'Totalul comenzii este sub minimul necesar pentru acest cod de reducere.'],
};

const cod: Catalog = {
  'cod.label': ['Cash on Delivery', 'Nachnahme', 'Paiement à la livraison', 'Contra reembolso', 'Płatność przy odbiorze', 'Plată la livrare (ramburs)'],
  'cod.placeOrder': ['Place order, pay on delivery', 'Bestellen, bei Lieferung bezahlen', 'Commander, payer à la livraison', 'Hacer pedido, pagar al recibir', 'Zamawiam, płacę przy odbiorze', 'Plasează comanda, plătești la livrare'],
  'cod.addressNotFound': [
    "We couldn't find this address. Please check the street, city and postal code.",
    'Wir konnten diese Adresse nicht finden. Bitte prüfen Sie Straße, Ort und Postleitzahl.',
    "Nous n'avons pas trouvé cette adresse. Veuillez vérifier la rue, la ville et le code postal.",
    'No hemos encontrado esta dirección. Revise la calle, la ciudad y el código postal.',
    'Nie znaleźliśmy tego adresu. Sprawdź ulicę, miejscowość i kod pocztowy.',
    'Nu am găsit această adresă. Verifică strada, localitatea și codul poștal.',
  ],
  'cod.addressImprecise': [
    'Please enter your full street address, including the street name and house number.',
    'Bitte geben Sie Ihre vollständige Adresse mit Straßennamen und Hausnummer ein.',
    "Veuillez saisir votre adresse complète, avec le nom de la rue et le numéro.",
    'Introduzca su dirección completa, con el nombre de la calle y el número.',
    'Podaj pełny adres, w tym nazwę ulicy i numer domu.',
    'Introdu adresa completă, inclusiv numele străzii și numărul.',
  ],
  'cod.postalMismatch': [
    "The postal code doesn't match this address. Please check it.",
    'Die Postleitzahl passt nicht zu dieser Adresse. Bitte prüfen Sie sie.',
    "Le code postal ne correspond pas à cette adresse. Veuillez le vérifier.",
    'El código postal no coincide con esta dirección. Compruébelo.',
    'Kod pocztowy nie pasuje do tego adresu. Sprawdź go.',
    'Codul poștal nu corespunde acestei adrese. Te rugăm să îl verifici.',
  ],
  'cod.countryMismatch': [
    'This address is not in the selected country.',
    'Diese Adresse befindet sich nicht im ausgewählten Land.',
    "Cette adresse ne se trouve pas dans le pays sélectionné.",
    'Esta dirección no está en el país seleccionado.',
    'Ten adres nie znajduje się w wybranym kraju.',
    'Această adresă nu se află în țara selectată.',
  ],
  'cod.checkUnavailable': [
    "We couldn't verify your address right now. Please try again in a moment.",
    'Wir konnten Ihre Adresse gerade nicht überprüfen. Bitte versuchen Sie es gleich noch einmal.',
    "Nous n'avons pas pu vérifier votre adresse pour le moment. Veuillez réessayer dans un instant.",
    'No hemos podido verificar su dirección en este momento. Inténtelo de nuevo en unos instantes.',
    'Nie mogliśmy teraz zweryfikować adresu. Spróbuj ponownie za chwilę.',
    'Nu am putut verifica adresa acum. Te rugăm să încerci din nou în câteva momente.',
  ],
};

const CATALOG: Catalog = {
  ...addressLabels,
  ...addressPlaceholders,
  ...checkoutFields,
  ...orderSummary,
  ...payment,
  ...paypalCard,
  ...productSelector,
  ...expressCheckout,
  ...orderTracking,
  ...orderCard,
  ...shipment,
  ...orderDetails,
  ...addToOrder,
  ...misc,
  ...validation,
  ...paymentErrors,
  ...checkoutMessages,
  ...coupon,
  ...cod,
};

export type TranslationKey = keyof typeof CATALOG;
type LocaleMap = Record<TranslationKey, string>;

function projectLocale(index: number): LocaleMap {
  const map = {} as LocaleMap;
  for (const key of Object.keys(CATALOG) as TranslationKey[]) {
    map[key] = CATALOG[key][index];
  }
  return map;
}

const byLocale: Record<SupportedLanguage, LocaleMap> = {
  en: projectLocale(0),
  de: projectLocale(1),
  fr: projectLocale(2),
  es: projectLocale(3),
  pl: projectLocale(4),
  ro: projectLocale(5),
};

function normalizeLanguage(lang: SupportedLanguage | string): SupportedLanguage {
  return (lang in byLocale ? lang : 'en') as SupportedLanguage;
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return Object.entries(params).reduce(
    (acc, [name, value]) => acc.replace(`{${name}}`, String(value)),
    template,
  );
}

export function t(
  lang: SupportedLanguage | string,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const locale = normalizeLanguage(lang);
  const resolved = byLocale[locale][key] ?? byLocale.en[key] ?? key;
  return interpolate(resolved, params);
}

export function isTranslationKey(key: unknown): key is TranslationKey {
  return typeof key === 'string' && Object.hasOwn(CATALOG, key);
}

export function getTranslations(lang: SupportedLanguage | string): LocaleMap {
  return byLocale[normalizeLanguage(lang)];
}

export default byLocale;
