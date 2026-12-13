import { REAL_EVAL_CORPUS, type EvalDocument } from './real-corpus';

export const MULTILINGUAL_EXTRA_DOCS: EvalDocument[] = [
  {
    id: 'prod_budget_laptop_38k',
    url: 'https://laptops.example.in/lenovo-ideapad-slim-3-ryzen5',
    domain: 'laptops.example.in',
    title: 'Lenovo IdeaPad Slim 3 Student Laptop — 38990 INR',
    text: 'Affordable thin-and-light laptop with AMD Ryzen 5, 16GB RAM, and 512GB NVMe SSD for coding and college projects. Price 38990 rupees.',
    category: 'product',
    daysAgo: 4,
  },
  {
    id: 'hi_doc_python_hindi',
    url: 'https://hindi-tech.example.in/python-asyncio-tutorial-hi',
    domain: 'hindi-tech.example.in',
    title: 'पायथन में एसिंक्रोनस प्रोग्रामिंग (Asyncio) गाइड',
    text: 'पायथन asyncio और TaskGroup की मदद से तेज़ नेटवर्क रिक्वेस्ट और कॉनकरेंट कार्य कैसे चलाएं। उदाहरण और एरर हैंडलिंग टिप्स।',
    category: 'documentation',
    daysAgo: 2,
  },
  {
    id: 'hi_doc_rental_bengaluru',
    url: 'https://hindi-homes.example.in/bengaluru-koramangala-room-hi',
    domain: 'hindi-homes.example.in',
    title: 'बेंगलुरु में मेट्रो के पास किफायती किराये का कमरा',
    text: 'ऑफिस के पास कम किराये वाला 1BHK और सिंगल रूम उपलब्ध है। वाई-फाई, बिजली बैकअप और मेट्रो स्टेशन से 5 मिनट की पैदल दूरी।',
    category: 'product',
    daysAgo: 3,
  },
  {
    id: 'hi_doc_laptop_shopping',
    url: 'https://hindi-shop.example.in/budget-laptops-students-hi',
    domain: 'hindi-shop.example.in',
    title: 'छात्रों के लिए कम कीमत वाले बेहतरीन लैपटॉप (40 हजार से कम)',
    text: 'कोडिंग और पढ़ाई के लिए 40000 रुपये से कम बजट में 16GB रैम और SSD वाले हल्के लैपटॉप की तुलना और समीक्षा।',
    category: 'product',
    daysAgo: 5,
  },
  {
    id: 'hinglish_doc_k8s',
    url: 'https://techhindi.example.in/k8s-networking-hinglish',
    domain: 'techhindi.example.in',
    title: 'Kubernetes Networking Hinglish Guide: Pod IP aur CNI Setup',
    text: 'Is article mein Rajesh ne Calico aur Cilium CNI plugins se Kubernetes cluster mein Pod networking aur Service routing configure karna samjhaya hai.',
    category: 'blog',
    daysAgo: 6,
  },
  {
    id: 'hi_doc_manali_travel',
    url: 'https://yatra.example.in/delhi-manali-bus-safar-hi',
    domain: 'yatra.example.in',
    title: 'दिल्ली से मनाली बस यात्रा और घूमने की जगहें',
    text: 'कश्मीरी गेट और मजनू का टीला से रात की वोल्वो बस, सोलंग वैली, अटल टनल और होटल बुकिंग की पूरी जानकारी।',
    category: 'blog',
    daysAgo: 8,
  },
  {
    id: 'hi_doc_internship_priya',
    url: 'https://rojgar.example.in/software-internship-pune-hi',
    domain: 'rojgar.example.in',
    title: 'पुणे टेक कंपनी में सॉफ्टवेयर इंजीनियरिंग इंटर्नशिप — 45000 स्टाइपेंड',
    text: 'फ्रेशर्स और फाइनल ईयर छात्रों के लिए बैकएंड डेवलपमेंट इंटर्नशिप, मासिक स्टाइपेंड 45000 रुपये, मेंटरशिप प्रिया शर्मा द्वारा।',
    category: 'job',
    daysAgo: 1,
  },
  {
    id: 'hi_doc_database_index',
    url: 'https://hindi-tech.example.in/postgresql-indexing-b-tree-hi',
    domain: 'hindi-tech.example.in',
    title: 'डेटाबेस इंडेक्सिंग: PostgreSQL में B-Tree और GIN इंडेक्स कैसे काम करते हैं',
    text: 'बड़ी टेबल में तेज़ सर्च के लिए B-Tree और JSONB डेटा के लिए GIN इंडेक्स बनाने और क्वेरी प्लान ऑप्टिमाइज़ करने का तरीका।',
    category: 'article',
    daysAgo: 7,
  },
];

export const EXPANDED_MULTILINGUAL_CORPUS: EvalDocument[] = [
  ...REAL_EVAL_CORPUS,
  ...MULTILINGUAL_EXTRA_DOCS,
];

export interface MultilingualEvalQuery {
  id: string;
  query: string;
  relevantIds: string[];
  kind: 'hinglish_to_en' | 'hindi_to_en' | 'hindi_to_hi' | 'en_to_hi' | 'mixed';
  split: 'primary' | 'held_out';
}

export const MULTILINGUAL_EVAL_QUERIES: MultilingualEvalQuery[] = [
  // Primary (24)
  { id: 'ml01', query: 'saste room jo office ke paas ho', relevantIds: ['rent_office_commute_room', 'hi_doc_rental_bengaluru'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml02', query: 'kal wali python documentation', relevantIds: ['doc_py_asyncio', 'hi_doc_python_hindi'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml03', query: 'maine kaunsi internship dekhi thi', relevantIds: ['job_intern_50k', 'hi_doc_internship_priya', 'job_intern_25k_distractor'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml04', query: 'कम कीमत वाले लैपटॉप', relevantIds: ['hi_doc_laptop_shopping', 'prod_budget_laptop_38k'], kind: 'hindi_to_hi', split: 'primary' },
  { id: 'ml05', query: 'database indexing ka article', relevantIds: ['doc_pg_index', 'hi_doc_database_index'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml06', query: 'Bangalore mein affordable accommodation', relevantIds: ['rent_indiranagar_2bhk', 'rent_koramangala_1bhk', 'hi_doc_rental_bengaluru'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml07', query: 'कार्यालय के पास सस्ता किराये का कमरा', relevantIds: ['rent_office_commute_room', 'hi_doc_rental_bengaluru'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml08', query: 'काले रंग की डेनिम जैकेट दो हजार से कम', relevantIds: ['prod_black_jacket_1799'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml09', query: 'पायथन एसिंक प्रोग्रामिंग ट्यूटोरियल', relevantIds: ['hi_doc_python_hindi', 'doc_py_asyncio'], kind: 'hindi_to_hi', split: 'primary' },
  { id: 'ml10', query: '50000 stipend wali backend internship', relevantIds: ['job_intern_50k'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml11', query: '2000 rupaye se kam kaala denim jacket', relevantIds: ['prod_black_jacket_1799'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml12', query: 'Indiranagar mein 2BHK flat kiraye par', relevantIds: ['rent_indiranagar_2bhk'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml13', query: 'ट्रेन और मंदिर क्योटो जापान यात्रा', relevantIds: ['trv_kyoto_5day'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml14', query: 'दिल्ली से मनाली जाने वाली रात की बस', relevantIds: ['hi_doc_manali_travel', 'trv_manali_volvo'], kind: 'hindi_to_hi', split: 'primary' },
  { id: 'ml15', query: 'पुणे में सॉफ्टवेयर इंटर्नशिप प्रिया शर्मा', relevantIds: ['hi_doc_internship_priya'], kind: 'hindi_to_hi', split: 'primary' },
  { id: 'ml16', query: 'docker mein data save karne ke liye volumes aur overlay2', relevantIds: ['doc_docker_storage'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml17', query: 'डॉकर कंटेनर स्टोरेज वॉल्यूम कैसे इस्तेमाल करें', relevantIds: ['doc_docker_storage'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml18', query: 'Rajesh wala Kubernetes networking blog', relevantIds: ['hinglish_doc_k8s', 'doc_k8s_net'], kind: 'mixed', split: 'primary' },
  { id: 'ml19', query: 'वर्चुअल हार्ड डिस्क का खाली स्पेस वापस पाना', relevantIds: ['doc_vm_compact'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml20', query: 'कॉलेज छात्रों के लिए सस्ता कोडिंग लैपटॉप', relevantIds: ['prod_budget_laptop_38k', 'hi_doc_laptop_shopping'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml21', query: 'European tourist visa ke liye documents aur insurance', relevantIds: ['trv_schengen_visa'], kind: 'hinglish_to_en', split: 'primary' },
  { id: 'ml22', query: 'शोर कम करने वाले ब्लूटूथ हेडफोन Sony', relevantIds: ['prod_headphones_sony'], kind: 'hindi_to_en', split: 'primary' },
  { id: 'ml23', query: 'affordable student coding laptop in Hindi', relevantIds: ['hi_doc_laptop_shopping', 'prod_budget_laptop_38k'], kind: 'en_to_hi', split: 'primary' },
  { id: 'ml24', query: 'PostgreSQL table fast search B-Tree GIN Hindi guide', relevantIds: ['hi_doc_database_index', 'doc_pg_index'], kind: 'en_to_hi', split: 'primary' },

  // Held-out (10)
  { id: 'mh01', query: 'हरे पौधे धूप से खाना कैसे बनाते हैं', relevantIds: ['edu_photosynthesis'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh02', query: 'छत पर सोलर पैनल लगाने की कीमत और नेट मीटरिंग', relevantIds: ['gen_solar_rooftop'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh03', query: 'पासपोर्ट रिन्यूअल अपॉइंटमेंट के लिए जरूरी कागजात', relevantIds: ['gen_passport_renew'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh04', query: 'barish mein cycle chain ke liye wet lube ya wax', relevantIds: ['gen_bike_maintenance'], kind: 'hinglish_to_en', split: 'held_out' },
  { id: 'mh05', query: 'कंप्यूटर मॉनिटर और कुर्सी की सही ऊंचाई गर्दन के आराम के लिए', relevantIds: ['gen_ergonomics'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh06', query: 'Koramangala metro ke paas sasta room Hindi listing', relevantIds: ['hi_doc_rental_bengaluru', 'rent_koramangala_1bhk'], kind: 'mixed', split: 'held_out' },
  { id: 'mh07', query: 'फर्श या घर के अंदर कम रोशनी वाले पौधे', relevantIds: ['gen_indoor_plants'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh08', query: 'फ्रेशर्स के लिए सॉफ्टवेयर डेवलपर भर्ती 2026', relevantIds: ['job_grad_swe', 'hi_doc_internship_priya'], kind: 'hindi_to_en', split: 'held_out' },
  { id: 'mh09', query: 'South Goa mein shant beach aur bamboo cottage', relevantIds: ['trv_goa_south'], kind: 'hinglish_to_en', split: 'held_out' },
  { id: 'mh10', query: 'highway par electric car fast charging station', relevantIds: ['news_ev_charging'], kind: 'hinglish_to_en', split: 'held_out' },
];
