-- Update Jozef card About Us & Terms and Conditions copy in D1 settings
INSERT INTO settings (key, value) VALUES (
  'about_ar',
  'متجر متكامل لبيع العملات الرقمية، حسابات الألعاب، بطاقات الشحن، وخدمات الاشتراكات.
نوفر لك أفضل الأسعار، شحن فوري، دعم على مدار الساعة.

تأسس متجرنا ليكون وجهتك الأولى لكل عشاق الألعاب والتطبيقات.

نضمن لك تجربة شراء آمنة وسريعة بفضل تقنياتنا المتطورة وفريق الدعم المحترف.

شكراً لثقتك بـ Jozef card!'
) ON CONFLICT(key) DO UPDATE SET value = excluded.value;

INSERT INTO settings (key, value) VALUES (
  'about_en',
  'A comprehensive store for selling digital currencies, game accounts, top-up cards, and subscription services.
We provide the best prices, instant delivery, and 24/7 support.

Our store was founded to be your #1 destination for all gaming and app enthusiasts.

We guarantee a safe and fast shopping experience thanks to our advanced systems and professional support team.

Thank you for trusting Jozef card!'
) ON CONFLICT(key) DO UPDATE SET value = excluded.value;

INSERT INTO settings (key, value) VALUES (
  'terms_ar',
  '1. جميع المنتجات رقمية ويتم تسليمها فورياً بعد الدفع.
2. تأكد من صحة بياناتك قبل إتمام الطلب.
3. في حال وجود مشكلة في المنتج، يرجى التواصل مع الدعم خلال 24 ساعة.
4. لا نسترد المبالغ بعد تسليم المنتج إلا في حال ثبوت خلل تقني.
5. الأسعار قابلة للتغيير حسب العروض.
6. استخدام المتجر يعني الموافقة على جميع الشروط.

للاستفسار: @jozef_card7 على تيليجرام.'
) ON CONFLICT(key) DO UPDATE SET value = excluded.value;

INSERT INTO settings (key, value) VALUES (
  'terms_en',
  '1. All products are digital and delivered instantly after payment.
2. Please verify your details before completing your order.
3. If there is any issue with a product, please contact support within 24 hours.
4. Refunds are not issued after delivery unless a technical fault is proven.
5. Prices are subject to change depending on offers.
6. Using the store means agreeing to all terms.

For inquiries: @jozef_card7 on Telegram.'
) ON CONFLICT(key) DO UPDATE SET value = excluded.value;

INSERT INTO settings (key, value) VALUES ('jozef_about_terms_v6', '1')
ON CONFLICT(key) DO UPDATE SET value = '1';
