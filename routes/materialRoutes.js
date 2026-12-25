const express = require('express');
const router = express.Router();
const Material = require('../models/Material');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { uploadToCloudinary } = require('../utils/cloudinaryHelper');

const { verifyToken } = require('../middleware/authMiddleware');

// Admin/Employee check
const canManageInventory = (req, res, next) => {
    const allowedRoles = ['admin', 'employee'];
    if (!allowedRoles.includes(req.user.role)) {
        return res.status(403).json({ message: 'Access denied: Requires Admin or Employee role' });
    }
    next();
};

// Multer config for material images
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dest = path.join(__dirname, '../uploads/materials');
        if (!fs.existsSync(dest)) {
            fs.mkdirSync(dest, { recursive: true });
        }
        cb(null, dest);
    },
    filename: (req, file, cb) => cb(null, `material_${Date.now()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage, limits: { fileSize: 2 * 1024 * 1024 } }); // 2MB max

// GET: List all materials (Public access)
router.get('/', async (req, res) => {
    try {
        let selectFields = 'name make description materialCode unit sellingPrice sellingTaxRate sellingTaxAmount stockQuantity images mrp isActive sellerId listingType';
        
        // If logged in, we might provide more info
        // Use ignoreExpiration so that admin/employee tokens still reveal purchase fields
        // even after session expiry — this is safe as it only controls read-field selection
        const authHeader = req.headers.authorization;
        if (authHeader) {
            try {
                const token = authHeader.split(' ')[1];
                const decoded = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
                if (['admin', 'employee', 'technician'].includes(decoded.role)) {
                    selectFields = 'name make description hsnCode materialCode unit purchasePrice purchaseTaxRate purchaseTaxAmount sellingPrice sellingTaxRate sellingTaxAmount stockQuantity reorderLevel warrantyMonths manufacturerCode images mrp isActive sellerId listingType approvalStatus';
                }
            } catch (e) {}
        }

        const materials = await Material.find({ isActive: true, approvalStatus: { $ne: 'rejected' } }).select(selectFields).populate('sellerId', 'name sellerProfile.storeName').sort({ name: 1 });
        res.json(materials);
    } catch (err) {
        res.status(500).json({ message: 'Error fetching materials', error: err.message });
    }
});

// GET: Low stock alerts (Admin/Employee only)
router.get('/alerts/low-stock', verifyToken, canManageInventory, async (req, res) => {
    try {
        const materials = await Material.find({ isActive: true });
        const lowStock = materials.filter(m => m.stockQuantity <= m.reorderLevel);
        res.json({
            count: lowStock.length,
            materials: lowStock.map(m => ({
                _id: m._id,
                name: m.name,
                make: m.make,
                stockQuantity: m.stockQuantity,
                reorderLevel: m.reorderLevel
            }))
        });
    } catch (err) {
        res.status(500).json({ message: 'Error checking stock alerts', error: err.message });
    }
});

// GET: Material usage report (Admin/Employee only)
router.get('/reports/usage', verifyToken, canManageInventory, async (req, res) => {
    try {
        const Booking = require('../models/Booking');
        const { startDate, endDate } = req.query;
        
        let dateFilter = {};
        if (startDate && endDate) {
            dateFilter = { createdAt: { $gte: new Date(startDate), $lte: new Date(endDate + 'T23:59:59Z') } };
        }

        // Get all bookings with materials
        const bookings = await Booking.find({
            ...dateFilter,
            'materialsUsed.0': { $exists: true }
        }).select('materialsUsed materialTotal materialTaxTotal createdAt');

        // Aggregate usage stats per material
        const usageMap = {};
        let totalRevenue = 0;
        let totalTax = 0;
        let totalInputTax = 0;
        let totalUnits = 0;

        bookings.forEach(b => {
            b.materialsUsed.forEach(m => {
                const key = m.materialId?.toString() || m.name;
                if (!usageMap[key]) {
                    usageMap[key] = {
                        name: m.name,
                        make: m.make,
                        totalQuantity: 0,
                        totalRevenue: 0,
                        totalTax: 0,
                        totalInputTax: 0,
                        usageCount: 0
                    };
                }
                usageMap[key].totalQuantity += m.quantity;
                usageMap[key].totalRevenue += m.sellingPrice * m.quantity;
                usageMap[key].totalTax += m.sellingTaxAmount * m.quantity;
                usageMap[key].totalInputTax += (m.purchaseTaxAmount || 0) * m.quantity;
                usageMap[key].usageCount += 1;
                totalRevenue += m.sellingPrice * m.quantity;
                totalTax += m.sellingTaxAmount * m.quantity;
                totalInputTax += (m.purchaseTaxAmount || 0) * m.quantity;
                totalUnits += m.quantity;
            });
        });

        const usageList = Object.values(usageMap).sort((a, b) => b.totalQuantity - a.totalQuantity);

        res.json({
            summary: {
                totalBookingsWithMaterials: bookings.length,
                totalUnitsUsed: totalUnits,
                totalMaterialRevenue: totalRevenue,
                totalMaterialOutputTax: totalTax,
                totalMaterialInputTax: totalInputTax,
                netMaterialLiability: totalTax - totalInputTax
            },
            materials: usageList
        });
    } catch (err) {
        res.status(500).json({ message: 'Error generating usage report', error: err.message });
    }
});

// GET: Single material (Public access)
router.get('/:id', async (req, res) => {
    try {
        let selectFields = 'name make description materialCode unit sellingPrice sellingTaxRate sellingTaxAmount stockQuantity images mrp isActive sellerId listingType specifications';

        // Use ignoreExpiration so admin/employee tokens still reveal purchase fields
        const authHeader = req.headers.authorization;
        if (authHeader) {
            try {
                const token = authHeader.split(' ')[1];
                const decoded = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
                if (['admin', 'employee', 'technician'].includes(decoded.role)) {
                    selectFields = 'name make description hsnCode materialCode unit purchasePrice purchaseTaxRate purchaseTaxAmount sellingPrice sellingTaxRate sellingTaxAmount stockQuantity reorderLevel warrantyMonths manufacturerCode images mrp isActive sellerId listingType specifications';
                }
            } catch (e) {}
        }
        
        const material = await Material.findById(req.params.id).select(selectFields).populate('sellerId', 'name email phone sellerProfile');
        if (!material) return res.status(404).json({ message: 'Material not found' });
        res.json(material);
    } catch (err) {
        res.status(500).json({ message: 'Error fetching material', error: err.message });
    }
});

// POST: Preview material details from an e-commerce product URL
router.post('/preview-from-url', verifyToken, canManageInventory, async (req, res) => {
    try {
        const { url } = req.body;
        if (!url || typeof url !== 'string') {
            return res.status(400).json({ message: 'A valid product URL is required' });
        }

        let parsedUrl;
        try {
            parsedUrl = new URL(url.trim());
            if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
                return res.status(400).json({ message: 'URL must start with http:// or https://' });
            }
        } catch {
            return res.status(400).json({ message: 'Invalid URL format' });
        }

        // SSRF protection: block localhost & private/link-local IP ranges
        const isPrivateIp = (ip) => {
            if (!ip) return true;
            if (ip === '::1' || ip === '0.0.0.0' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) return true;
            const parts = ip.split('.').map(Number);
            if (parts.length !== 4 || parts.some(isNaN)) return false;
            const [a, b] = parts;
            return (
                a === 127 ||
                a === 10 ||
                a === 0 ||
                (a === 169 && b === 254) ||
                (a === 172 && b >= 16 && b <= 31) ||
                (a === 192 && b === 168)
            );
        };
        const hostname = parsedUrl.hostname.toLowerCase();
        if (hostname === 'localhost' || hostname.endsWith('.local') || isPrivateIp(hostname)) {
            return res.status(400).json({ message: 'Private or local network URLs are not allowed' });
        }
        try {
            const dns = require('dns').promises;
            const resolved = await dns.lookup(hostname);
            if (isPrivateIp(resolved.address)) {
                return res.status(400).json({ message: 'URL resolves to a private or restricted IP address' });
            }
        } catch {
            return res.status(400).json({ message: 'Could not resolve hostname' });
        }

        const axios = require('axios');
        const response = await axios.get(parsedUrl.toString(), {
            timeout: 10000,
            maxRedirects: 5,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9'
            }
        });

        const html = typeof response.data === 'string' ? response.data : '';
        if (!html) {
            return res.status(422).json({ message: 'Could not read HTML content from the provided URL' });
        }

        const decodeEntities = (str = '') =>
            String(str)
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/&#x27;/g, "'")
                .replace(/&nbsp;/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

        const getMeta = (attr, val) => {
            const re = new RegExp(`<meta[^>]+${attr}=["']${val}["'][^>]+content=["']([^"']+)["']`, 'i');
            const reRev = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${val}["']`, 'i');
            const m = html.match(re) || html.match(reRev);
            return m ? decodeEntities(m[1]) : '';
        };

        let name = '';
        let make = '';
        let description = '';
        let price = 0;
        let images = [];

        // 1. Try JSON-LD Product schema
        const ldMatches = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
        for (const block of ldMatches) {
            try {
                const rawJson = block.replace(/<script[^>]*>|<\/script>/gi, '').trim();
                const parsed = JSON.parse(rawJson);
                const items = Array.isArray(parsed) ? parsed : (parsed['@graph'] ? parsed['@graph'] : [parsed]);
                for (const item of items) {
                    if (item && (item['@type'] === 'Product' || (Array.isArray(item['@type']) && item['@type'].includes('Product')))) {
                        if (!name && item.name) name = decodeEntities(item.name);
                        if (!description && item.description) description = decodeEntities(item.description);
                        if (!make && item.brand) {
                            make = decodeEntities(typeof item.brand === 'string' ? item.brand : (item.brand.name || ''));
                        }
                        if (item.image) {
                            const imgs = Array.isArray(item.image) ? item.image : [item.image];
                            imgs.forEach(img => {
                                const imgUrl = typeof img === 'string' ? img : img?.url;
                                if (imgUrl && !images.includes(imgUrl)) images.push(imgUrl);
                            });
                        }
                        const offers = Array.isArray(item.offers) ? item.offers[0] : item.offers;
                        if (!price && offers) {
                            const rawPrice = offers.price || offers.lowPrice || offers.highPrice;
                            if (rawPrice) price = parseFloat(String(rawPrice).replace(/[^0-9.]/g, '')) || 0;
                        }
                    }
                }
            } catch {
                // Ignore malformed JSON-LD blocks
            }
        }

        // 2. Fallback to OpenGraph / Meta tags / Title
        if (!name) name = getMeta('property', 'og:title') || getMeta('name', 'twitter:title');
        if (!name) {
            const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            if (titleMatch) name = decodeEntities(titleMatch[1]);
        }
        if (!description) {
            description = getMeta('property', 'og:description') || getMeta('name', 'description') || getMeta('name', 'twitter:description');
        }
        const ogImage = getMeta('property', 'og:image') || getMeta('name', 'twitter:image');
        if (ogImage && !images.includes(ogImage)) {
            images.unshift(ogImage);
        }
        if (!price) {
            const metaPrice = getMeta('property', 'product:price:amount') || getMeta('property', 'og:price:amount');
            if (metaPrice) price = parseFloat(metaPrice.replace(/[^0-9.]/g, '')) || 0;
        }
        if (!make) {
            make = getMeta('property', 'product:brand') || parsedUrl.hostname.replace(/^www\./, '').split('.')[0];
        }

        // Check for existing duplicate by sourceUrl or name
        const duplicateQuery = [{ sourceUrl: parsedUrl.toString() }];
        if (name) {
            duplicateQuery.push({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
        }
        const existing = await Material.findOne({ $or: duplicateQuery }).select('_id name materialCode').lean();

        // Suggest GST rate based on common electrical/appliance keywords
        const textForTax = `${name} ${description}`.toLowerCase();
        let suggestedTaxRate = 18;
        if (/\b(air conditioner|ac|stabilizer|refrigerator|washing machine|dishwasher)\b/.test(textForTax)) {
            suggestedTaxRate = 28;
        } else if (/\b(solar|photovoltaic|led bulb)\b/.test(textForTax)) {
            suggestedTaxRate = 12;
        }

        res.json({
            name: name || '',
            make: make || '',
            description: description || name || '',
            mrp: price || '',
            sellingPrice: price || '',
            purchasePrice: price ? Math.round(price * 0.8) : '',
            suggestedTaxRate,
            images: images.slice(0, 5),
            sourceUrl: parsedUrl.toString(),
            duplicateWarning: existing ? `Similar material already exists: "${existing.name}" (${existing.materialCode || existing._id})` : null
        });
    } catch (err) {
        const status = err.response?.status;
        res.status(422).json({
            message: status
                ? `E-commerce portal returned HTTP ${status}. You can still enter the details manually.`
                : `Failed to fetch product preview: ${err.message}`,
            error: err.message
        });
    }
});

// POST: Create material (Admin/Employee only)
router.post('/', verifyToken, canManageInventory, async (req, res) => {
    try {
        const material = new Material(req.body);
        await material.save();
        res.status(201).json(material);
    } catch (err) {
        res.status(400).json({ message: 'Error creating material', error: err.message });
    }
});

// POST: Bulk CSV Import (Admin/Employee only)
router.post('/bulk-import', verifyToken, canManageInventory, async (req, res) => {
    try {
        const { materials } = req.body;
        if (!Array.isArray(materials) || materials.length === 0) {
            return res.status(400).json({ message: 'materials array is required' });
        }

        const results = { created: 0, errors: [] };

        for (let i = 0; i < materials.length; i++) {
            try {
                const item = materials[i];
                // Validate required fields
                if (!item.name || !item.make || !item.description || 
                    item.purchasePrice === undefined || item.purchaseTaxRate === undefined ||
                    item.sellingPrice === undefined || item.sellingTaxRate === undefined) {
                    results.errors.push({ row: i + 1, error: 'Missing required fields' });
                    continue;
                }

                // Remove batchNumber if it exists in imported data (since it's removed from model)
                if (item.batchNumber) delete item.batchNumber;

                const mat = new Material(item);
                await mat.save();
                results.created++;
            } catch (err) {
                results.errors.push({ row: i + 1, error: err.message });
            }
        }

        res.json({
            message: `Imported ${results.created} of ${materials.length} materials`,
            ...results
        });
    } catch (err) {
        res.status(500).json({ message: 'Bulk import failed', error: err.message });
    }
});

// POST: Upload material image (Cloudinary)
router.post('/:id/upload-image', verifyToken, canManageInventory, upload.single('image'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'No image file provided' });

        const material = await Material.findById(req.params.id);
        if (!material) {
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(404).json({ message: 'Material not found' });
        }

        // Upload to Cloudinary
        const cloudinaryResult = await uploadToCloudinary(req.file.path, 'wattorbit/materials');
        
        // Push to images array
        if (!material.images) material.images = [];
        material.images.push(cloudinaryResult.url);
        await material.save();

        // Clean up temp file
        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);

        res.json({ message: 'Image uploaded to Cloudinary', images: material.images, material });
    } catch (err) {
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        res.status(500).json({ message: 'Error uploading image to Cloudinary', error: err.message });
    }
});

// --- REVIEWS ---
const MaterialReview = require('../models/MaterialReview');

// POST: Add a review
router.post('/:id/reviews', verifyToken, async (req, res) => {
    try {
        const { rating, comment, images } = req.body;
        const materialId = req.params.id;
        const userId = req.user.id || req.user._id;
        const userName = req.user.name || req.user.username;

        // Check if user already reviewed
        const existing = await MaterialReview.findOne({ materialId, userId });
        if (existing) return res.status(400).json({ message: 'You have already reviewed this material' });

        const review = new MaterialReview({
            materialId,
            userId,
            userName,
            rating,
            comment,
            images: images || []
        });

        await review.save();
        res.status(201).json(review);
    } catch (err) {
        res.status(400).json({ message: 'Error adding review', error: err.message });
    }
});

// GET: Get reviews for a material
router.get('/:id/reviews', async (req, res) => {
    try {
        const reviews = await MaterialReview.find({ materialId: req.params.id }).sort({ createdAt: -1 });
        res.json(reviews);
    } catch (err) {
        res.status(500).json({ message: 'Error fetching reviews', error: err.message });
    }
});

// PUT: Update material (Admin/Employee only)
router.put('/:id', verifyToken, canManageInventory, async (req, res) => {
    try {
        const material = await Material.findById(req.params.id);
        if (!material) return res.status(404).json({ message: 'Material not found' });
        
        // Update fields
        Object.assign(material, req.body);
        await material.save(); // triggers pre-save hooks for tax calc
        
        res.json(material);
    } catch (err) {
        res.status(400).json({ message: 'Error updating material', error: err.message });
    }
});

// DELETE: Deactivate material (Admin/Employee only)
router.delete('/:id', verifyToken, canManageInventory, async (req, res) => {
    try {
        const material = await Material.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
        if (!material) return res.status(404).json({ message: 'Material not found' });
        res.json({ message: 'Material deactivated' });
    } catch (err) {
        res.status(500).json({ message: 'Error deactivating material', error: err.message });
    }
});

module.exports = router;
