const axios = require('axios');

const DELHIVERY_API_URL = process.env.DELHIVERY_API_URL || 'https://track.delhivery.com';
const DELHIVERY_API_TOKEN = process.env.DELHIVERY_API_TOKEN || process.env.DELHIVERY_API_KEY || '';

/**
 * Creates a shipment on Delhivery
 */
async function createShipment({ orderId, pickupDetails, deliveryDetails, packageDetails }) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }

    const payload = {
        pickup_location: {
            name: pickupDetails.name || 'Warehouse',
            add: pickupDetails.address || '',
            city: pickupDetails.city || '',
            pin_code: pickupDetails.pincode || '',
            country: 'India',
            phone: pickupDetails.phone || ''
        },
        shipments: [
            {
                name: deliveryDetails.name || 'Customer',
                add: deliveryDetails.address || '',
                pin: deliveryDetails.pincode || '',
                city: deliveryDetails.city || '',
                state: deliveryDetails.state || '',
                country: 'India',
                phone: deliveryDetails.phone || '',
                order: orderId,
                payment_mode: packageDetails.payment_mode || 'Prepaid',
                cod_amount: packageDetails.cod_amount || 0,
                weight: packageDetails.weight || 500, // default 500g
                quantity: packageDetails.quantity || 1,
                products_desc: packageDetails.name || 'Material Order'
            }
        ]
    };

    try {
        const formData = new URLSearchParams();
        formData.append('format', 'json');
        formData.append('data', JSON.stringify(payload));

        const response = await axios.post(`${DELHIVERY_API_URL}/api/cmu/create.json`, formData, {
            headers: {
                'Authorization': `Token ${DELHIVERY_API_TOKEN}`,
                'Content-Type': 'application/x-www-form-urlencoded'
            }
        });

        const data = response.data;
        if (data && data.success && data.packages && data.packages.length > 0) {
            const pkg = data.packages[0];
            return {
                success: true,
                awb: pkg.waybill,
                shipment_id: pkg.ref_num, // Delhivery uses ref_num or waybill
                message: data.rmk
            };
        } else {
            return {
                success: false,
                message: data.rmk || 'Failed to create shipment on Delhivery'
            };
        }
    } catch (error) {
        console.error('[Delhivery] Create Shipment Error:', error.response?.data || error.message);
        throw new Error('Delhivery API error: ' + (error.response?.data?.error || error.message));
    }
}

/**
 * Tracks a shipment by AWB number
 */
async function trackShipment(awbNumber) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }

    try {
        const response = await axios.get(`${DELHIVERY_API_URL}/api/v1/packages/json/?waybill=${awbNumber}&token=${DELHIVERY_API_TOKEN}`);
        return response.data;
    } catch (error) {
        console.error('[Delhivery] Track Shipment Error:', error.response?.data || error.message);
        throw new Error('Delhivery API error: ' + (error.response?.data?.error || error.message));
    }
}

/**
 * Cancels a shipment by AWB number
 */
async function cancelShipment(awbNumber) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }

    try {
        const response = await axios.post(`${DELHIVERY_API_URL}/api/p/edit`, {
            waybill: awbNumber,
            cancellation: true
        }, {
            headers: {
                'Authorization': `Token ${DELHIVERY_API_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });
        return response.data;
    } catch (error) {
        console.error('[Delhivery] Cancel Shipment Error:', error.response?.data || error.message);
        throw new Error('Delhivery API error: ' + (error.response?.data?.error || error.message));
    }
}

/**
 * Fetches shipping label / packing slip for an AWB number
 */
async function getPackingSlip(awbNumber) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }

    try {
        const response = await axios.get(`${DELHIVERY_API_URL}/api/p/packing_slip?wbns=${awbNumber}&pdf=true`, {
            headers: {
                'Authorization': `Token ${DELHIVERY_API_TOKEN}`
            }
        });
        return response.data;
    } catch (error) {
        console.error('[Delhivery] Packing Slip Error:', error.response?.data || error.message);
        throw new Error('Delhivery API error: ' + (error.response?.data?.error || error.message));
    }
}

/**
 * Checks pincode serviceability and COD availability
 */
async function checkServiceability(pincode) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }
    try {
        const response = await axios.get(`${DELHIVERY_API_URL}/c/api/pin-codes/json/?filter_codes=${pincode}`, {
            headers: {
                'Authorization': `Token ${DELHIVERY_API_TOKEN}`
            }
        });
        const codes = response.data?.delivery_codes || [];
        if (codes.length === 0) {
            return { serviceable: false, cod: false, message: 'Pincode not serviceable' };
        }
        const postal = codes[0].postal_code || {};
        return {
            serviceable: true,
            cod: postal.cod === 'Y',
            prepaid: postal.pre_paid === 'Y',
            city: postal.city,
            state: postal.state_code,
            remarks: postal.remarks || ''
        };
    } catch (error) {
        console.error('[Delhivery] Serviceability Error:', error.response?.data || error.message);
        throw new Error('Delhivery API error: ' + (error.response?.data?.error || error.message));
    }
}

/**
 * Schedules a pickup request on Delhivery
 */
async function requestPickup({ pickupLocation, pickupDate, pickupTime = '14:00:00', expectedPackageCount = 1 }) {
    if (!DELHIVERY_API_TOKEN) {
        throw new Error('Delhivery API token is not configured.');
    }
    const dateStr = pickupDate || new Date().toISOString().split('T')[0];
    try {
        const response = await axios.post(`${DELHIVERY_API_URL}/fm/request/new/`, {
            pickup_location: pickupLocation,
            pickup_date: dateStr,
            pickup_time: pickupTime,
            expected_package_count: expectedPackageCount
        }, {
            headers: {
                'Authorization': `Token ${DELHIVERY_API_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });
        return response.data;
    } catch (error) {
        console.error('[Delhivery] Pickup Request Error:', error.response?.data || error.message);
        throw new Error('Delhivery Pickup API error: ' + (error.response?.data?.error || error.message));
    }
}

module.exports = {
    createShipment,
    trackShipment,
    cancelShipment,
    getPackingSlip,
    checkServiceability,
    requestPickup
};
