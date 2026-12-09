// Mobile Menu Selector & Logic
if (window.location.hostname === 'mayonrentacar.com.ph') {
    const canonicalUrl = `https://www.mayonrentacar.com.ph${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.location.replace(canonicalUrl);
}

const menu = document.querySelector('#mobile-menu');
const menuLinks = document.querySelector('.navbar__menu');
// Support every navbar dropdown (Services, Guide, etc.), not just the first one.
const navDropdowns = Array.from(document.querySelectorAll('.navbar__item--dropdown')).map((dropdown) => ({
    dropdown,
    trigger: dropdown.querySelector('.navbar__links--dropdown'),
    dropdownMenu: dropdown.querySelector('.dropdown__menu')
})).filter((entry) => entry.trigger && entry.dropdownMenu);
const dropdownTriggers = navDropdowns.map((entry) => entry.trigger);

const PHONE_COUNTRIES = [
    { code: 'INT', name: 'International', dial: '+', flag: 'fa-solid fa-phone' },
    { code: 'PH', name: 'Philippines', dial: '+63', flag: '🇵🇭' },
    { code: 'US', name: 'United States', dial: '+1', flag: '🇺🇸' },
    { code: 'CA', name: 'Canada', dial: '+1', flag: '🇨🇦' },
    { code: 'AU', name: 'Australia', dial: '+61', flag: '🇦🇺' },
    { code: 'GB', name: 'United Kingdom', dial: '+44', flag: '🇬🇧' },
    { code: 'SG', name: 'Singapore', dial: '+65', flag: '🇸🇬' },
    { code: 'MY', name: 'Malaysia', dial: '+60', flag: '🇲🇾' },
    { code: 'TH', name: 'Thailand', dial: '+66', flag: '🇹🇭' },
    { code: 'ID', name: 'Indonesia', dial: '+62', flag: '🇮🇩' },
    { code: 'JP', name: 'Japan', dial: '+81', flag: '🇯🇵' },
    { code: 'KR', name: 'South Korea', dial: '+82', flag: '🇰🇷' },
    { code: 'CN', name: 'China', dial: '+86', flag: '🇨🇳' },
    { code: 'NZ', name: 'New Zealand', dial: '+64', flag: '🇳🇿' },
    { code: 'AE', name: 'United Arab Emirates', dial: '+971', flag: '🇦🇪' },
    { code: 'SA', name: 'Saudi Arabia', dial: '+966', flag: '🇸🇦' }
];

function findPhoneCountry(value) {
    const digits = String(value || '').replace(/[^\d+]/g, '');
    if (digits === '+') return PHONE_COUNTRIES[0];
    return PHONE_COUNTRIES
        .filter(country => digits.startsWith(country.dial))
        .sort((a, b) => b.dial.length - a.dial.length)[0] || PHONE_COUNTRIES[0];
}

function normalizePhoneValue(input, country) {
    const rawValue = String(input.value || '').trim().replace(/[^\d+]/g, '');
    if (!rawValue) return '';
    if (rawValue.startsWith('+')) return rawValue;
    if (rawValue.startsWith('0')) return `${country.dial}${rawValue.slice(1)}`;
    return `${country.dial}${rawValue}`;
}

function renderPhoneCountryIcon(button, country) {
    if (country.code === 'INT') {
        button.innerHTML = '<i class="fa-solid fa-phone" aria-hidden="true"></i>';
    } else {
        button.textContent = country.flag;
    }
}

function getPhoneDigitsWithoutCountryCode(value) {
    const typedCountry = findPhoneCountry(value);
    const cleanedValue = String(value || '').trim().replace(/[^\d+]/g, '');
    if (cleanedValue.startsWith(typedCountry.dial)) {
        return cleanedValue.slice(typedCountry.dial.length).replace(/^0+/, '');
    }
    return cleanedValue.replace(/^\+/, '').replace(/^0+/, '');
}

function setBookingContactFieldError(field, message) {
    const group = field.closest('.input-group');
    if (!group) return;

    const errorId = `${field.id || field.name}-validation-error`;
    let error = group.querySelector(`#${CSS.escape(errorId)}`);
    if (!error) {
        error = document.createElement('small');
        error.className = 'booking-field-error';
        error.id = errorId;
        group.appendChild(error);
    }

    error.textContent = message;
    field.classList.add('input-error');
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', errorId);
}

function clearBookingContactFieldError(field) {
    if (!field) return;
    field.classList.remove('input-error');
    field.removeAttribute('aria-invalid');
    const errorId = `${field.id || field.name}-validation-error`;
    if (field.getAttribute('aria-describedby') === errorId) field.removeAttribute('aria-describedby');
    field.closest('.input-group')?.querySelector(`#${CSS.escape(errorId)}`)?.remove();
}

function attachBookingContactRecoveryListeners(form) {
    ['contact_no', 'email'].forEach(name => {
        const field = form.querySelector(`[name="${name}"]`);
        if (!field) return;
        field.addEventListener('input', () => clearBookingContactFieldError(field));
        field.addEventListener('change', () => clearBookingContactFieldError(field));
    });
}

function validateBookingContactFields(form) {
    const phoneField = form.querySelector('[name="contact_no"]');
    const emailField = form.querySelector('[name="email"]');
    if (!phoneField || !emailField) return true;

    clearBookingContactFieldError(phoneField);
    clearBookingContactFieldError(emailField);

    const phone = phoneField.value.trim();
    const normalizedPhone = phone.replace(/[^\d+]/g, '');
    const selectedCountry = PHONE_COUNTRIES.find(country => country.code === phoneField.dataset.countryCode);
    const phoneIsEmpty = !normalizedPhone || normalizedPhone === selectedCountry?.dial;
    const phoneValid = /^(\+\d{7,15}|0\d{7,14})$/.test(normalizedPhone);
    const email = emailField.value.trim();
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
        !emailField.validity.typeMismatch;
    const invalidFields = [];

    if (!phoneValid) {
        setBookingContactFieldError(
            phoneField,
            phoneIsEmpty ? 'Please enter your mobile number.' : 'Please enter a valid mobile number.'
        );
        invalidFields.push(phoneField);
    }

    if (!emailValid) {
        setBookingContactFieldError(
            emailField,
            email ? 'Please enter a valid email address.' : 'Please enter your email address.'
        );
        invalidFields.push(emailField);
    }

    if (!invalidFields.length) return true;

    const firstInvalidField = invalidFields[0];
    firstInvalidField.scrollIntoView({ behavior: 'smooth', block: 'center' });
    firstInvalidField.focus({ preventScroll: true });
    window.alert(invalidFields.length === 2
        ? 'Please fill in your mobile number and email address before submitting.'
        : 'Please check your mobile number and email address before submitting.');
    return false;
}

function enhancePhoneInputs() {
    document.querySelectorAll('input[type="tel"]').forEach(input => {
        if (input.dataset.countryPickerReady === 'true') return;
        input.dataset.countryPickerReady = 'true';

        const country = findPhoneCountry(input.value || input.placeholder);
        const wrapper = document.createElement('div');
        wrapper.className = 'phone-input-group';
        input.parentNode.insertBefore(wrapper, input);
        wrapper.appendChild(input);

        const countryPicker = document.createElement('div');
        countryPicker.className = 'phone-country-picker';

        const countryButton = document.createElement('button');
        countryButton.type = 'button';
        countryButton.className = 'phone-country-button';
        countryButton.setAttribute('aria-label', `Selected country: ${country.name}`);
        countryButton.setAttribute('aria-expanded', 'false');
        countryButton.title = 'Select country';
        renderPhoneCountryIcon(countryButton, country);

        const countryMenu = document.createElement('div');
        countryMenu.className = 'phone-country-menu';
        countryMenu.setAttribute('role', 'listbox');

        const setCountry = selectedCountry => {
            const localDigits = getPhoneDigitsWithoutCountryCode(input.value);
            input.dataset.countryCode = selectedCountry.code;
            renderPhoneCountryIcon(countryButton, selectedCountry);
            countryButton.setAttribute('aria-label', `Selected country: ${selectedCountry.name}`);
            input.value = `${selectedCountry.dial}${localDigits}`;
            countryMenu.classList.remove('is-open');
            countryButton.setAttribute('aria-expanded', 'false');
        };

        PHONE_COUNTRIES.forEach(optionCountry => {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'phone-country-option';
            option.textContent = optionCountry.name;
            option.setAttribute('role', 'option');
            option.addEventListener('click', () => setCountry(optionCountry));
            countryMenu.appendChild(option);
        });

        countryButton.addEventListener('click', () => {
            const isOpen = countryMenu.classList.toggle('is-open');
            countryButton.setAttribute('aria-expanded', String(isOpen));
        });

        countryPicker.append(countryButton, countryMenu);

        const initialValue = String(input.value || '').trim();
        if (initialValue.startsWith(country.dial)) {
            input.value = initialValue.slice(country.dial.length).replace(/^[\s-]+/, '');
        }

        wrapper.insertBefore(countryPicker, input);
        input.dataset.countryCode = country.code;
        input.removeAttribute('placeholder');
        input.value = `${country.dial}${input.value}`;

        input.addEventListener('input', () => {
            const selectedCountry = PHONE_COUNTRIES.find(item => item.code === input.dataset.countryCode) || PHONE_COUNTRIES[0];
            if (!input.value.startsWith('+')) {
                const digitsOnly = input.value.replace(/\D/g, '');
                const dialDigits = selectedCountry.dial.slice(1);
                const localDigits = digitsOnly.startsWith(dialDigits) ? digitsOnly.slice(dialDigits.length) : digitsOnly;
                input.value = `${selectedCountry.dial}${localDigits}`;
            }

            const typedCountry = findPhoneCountry(input.value);
            const hasRecognizedCountryCode = PHONE_COUNTRIES.some(item => input.value.trim().startsWith(item.dial));
            if (hasRecognizedCountryCode) {
                setCountry(typedCountry);
            }
        });

        input.addEventListener('keydown', event => {
            const selectionStart = input.selectionStart ?? 0;
            const selectionEnd = input.selectionEnd ?? 0;
            const deletesPlus = (event.key === 'Backspace' && selectionStart <= 1) ||
                (event.key === 'Delete' && (selectionStart === 0 || (selectionStart === 0 && selectionEnd > 0)));

            if (deletesPlus) {
                event.preventDefault();
                input.setSelectionRange(1, 1);
            }
        });

        document.addEventListener('click', event => {
            if (!countryPicker.contains(event.target)) {
                countryMenu.classList.remove('is-open');
                countryButton.setAttribute('aria-expanded', 'false');
            }
        });

        const form = input.form;
        if (form && form.dataset.phoneSubmitReady !== 'true') {
            form.dataset.phoneSubmitReady = 'true';
            form.addEventListener('submit', () => {
                form.querySelectorAll('input[type="tel"]').forEach(phoneInput => {
                    const selectedCountry = PHONE_COUNTRIES.find(item => item.code === phoneInput.dataset.countryCode) || PHONE_COUNTRIES[0];
                    phoneInput.value = normalizePhoneValue(phoneInput, selectedCountry);
                });
            }, true);
        }
    });
}

document.addEventListener('DOMContentLoaded', enhancePhoneInputs);

function isMobileNavViewport() {
    return window.matchMedia('(max-width: 960px)').matches;
}

function syncMenuState(isOpen) {
    if (!menu || !menuLinks) return;

    menu.classList.toggle('is-active', isOpen);
    menuLinks.classList.toggle('active', isOpen);

    if (isMobileNavViewport()) {
        menuLinks.style.left = isOpen ? '0' : '-100%';
        menuLinks.style.opacity = isOpen ? '1' : '0';
        menuLinks.style.visibility = isOpen ? 'visible' : 'hidden';
        menuLinks.style.pointerEvents = isOpen ? 'auto' : 'none';
        menuLinks.style.zIndex = isOpen ? '99' : '';
    } else {
        menuLinks.style.removeProperty('left');
        menuLinks.style.removeProperty('opacity');
        menuLinks.style.removeProperty('visibility');
        menuLinks.style.removeProperty('pointer-events');
        menuLinks.style.removeProperty('z-index');
    }

    if (!isOpen) {
        closeAllDropdowns();
    }
}

function syncDropdownState(entry, isOpen) {
    const { dropdown, dropdownMenu } = entry;
    if (!dropdown || !dropdownMenu) return;

    dropdown.classList.toggle('is-open', isOpen);

    if (isMobileNavViewport()) {
        dropdownMenu.style.maxHeight = isOpen ? '760px' : '0px';
        dropdownMenu.style.padding = isOpen ? '12px 14px' : '0';
        dropdownMenu.style.opacity = '1';
        dropdownMenu.style.visibility = isOpen ? 'visible' : 'hidden';
        dropdownMenu.style.pointerEvents = isOpen ? 'auto' : 'none';
        dropdownMenu.style.transform = 'none';
    } else {
        dropdownMenu.style.maxHeight = '';
        dropdownMenu.style.padding = '';
        dropdownMenu.style.opacity = isOpen ? '1' : '0';
        dropdownMenu.style.visibility = isOpen ? 'visible' : 'hidden';
        dropdownMenu.style.pointerEvents = isOpen ? 'auto' : 'none';
        dropdownMenu.style.transform = isOpen ? 'translateX(-50%) translateY(0)' : 'translateX(-50%) translateY(8px)';
    }
}

function closeAllDropdowns(except) {
    navDropdowns.forEach((entry) => {
        if (entry.dropdown !== except) {
            syncDropdownState(entry, false);
        }
    });
}

// Kept for compatibility with any other callers expecting the old name.
function syncServicesDropdownState(isOpen) {
    if (navDropdowns[0]) syncDropdownState(navDropdowns[0], isOpen);
}

if (menu) {
    menu.addEventListener('click', function(e) {
        e.preventDefault();
        syncMenuState(!menuLinks.classList.contains('active'));
    });
}

navDropdowns.forEach((entry) => {
    const { dropdown, trigger, dropdownMenu } = entry;

    trigger.addEventListener('click', (e) => {
        e.preventDefault();
        const willOpen = !dropdown.classList.contains('is-open');
        closeAllDropdowns(dropdown);
        syncDropdownState(entry, willOpen);
    });

    dropdownMenu.querySelectorAll('.dropdown__link').forEach((link) => {
        link.addEventListener('click', () => {
            syncDropdownState(entry, false);
            if (isMobileNavViewport()) {
                syncMenuState(false);
            }
        });
    });
});

if (navDropdowns.length) {
    document.addEventListener('click', (e) => {
        const clickedInsideAnyDropdown = navDropdowns.some((entry) => entry.dropdown.contains(e.target));
        if (!clickedInsideAnyDropdown) {
            closeAllDropdowns();
        }
    });

    window.addEventListener('resize', () => {
        closeAllDropdowns();
        if (!isMobileNavViewport()) {
            syncMenuState(false);
        }
    });
}

// Multi-step Booking Form Wizard Engine
document.addEventListener('DOMContentLoaded', () => {
    const DEBUG = false;
    const isLocalDevelopment = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const BOOKING_API_ENDPOINT = isLocalDevelopment ? 'http://127.0.0.1:3000/api/bookings' : '/api/bookings';

    const ratesEndpointCandidates = isLocalDevelopment
        ? ['http://127.0.0.1:3000/api/rates', '/api/rates']
        : ['/api/rates', 'https://api.mayonrentacar.com.ph/api/rates'];
    const locationSelects = {
        pickup: document.querySelectorAll('select[name="pickup_address"].self-drive-location-select'),
        return: document.querySelectorAll('select[name="return_address"].self-drive-location-select')
    };
    const isLandingBookingForm = Boolean(document.getElementById('type-self-drive') && document.getElementById('type-with-driver'));

    const bindLocationDetailFields = (select, addressFieldId, addressGroupId, flightFieldId, flightGroupId) => {
        const addressField = document.getElementById(addressFieldId);
        const addressGroup = document.getElementById(addressGroupId);
        const flightField = document.getElementById(flightFieldId);
        const flightGroup = document.getElementById(flightGroupId);
        if (!select || !addressField || !addressGroup || !flightField || !flightGroup) return;

        const update = () => {
            const location = select.value.toLowerCase();
            const isAirport = location.includes('bicol international airport');
            const needsExactAddress = Boolean(select.value) && !location.includes('self') && !isAirport;

            addressGroup.hidden = !needsExactAddress;
            addressGroup.style.display = needsExactAddress ? 'flex' : '';
            addressField.required = needsExactAddress;
            if (!needsExactAddress) addressField.value = '';

            flightGroup.hidden = !isAirport;
            flightGroup.style.display = isAirport ? 'flex' : '';
            flightField.required = isAirport;
            if (!isAirport) flightField.value = '';
        };

        select.addEventListener('change', update);
        update();
    };

    const hasSelfDriveLocationForm = Boolean(locationSelects.pickup.length || locationSelects.return.length);

    if (hasSelfDriveLocationForm) {
        bindLocationDetailFields(
            document.getElementById('pickup_address'),
            'pickup_location_address',
            'pickup-location-address-group',
            'pickup_flight_number',
            'pickup-location-flight-group'
        );
        bindLocationDetailFields(
            document.getElementById('return_address'),
            'return_location_address',
            'return-location-address-group',
            'return_flight_number',
            'return-location-flight-group'
        );
    }

    const formatLocationRate = (location, rate) => {
        const numericRate = Number(rate || 0);
        return numericRate === 0
            ? `${location} - Free`
            : `${location} - ₱${numericRate.toLocaleString('en-PH')}`;
    };

    async function loadSelfDriveLocationRates() {
        if (!locationSelects.pickup.length && !locationSelects.return.length) return;

        for (const endpoint of ratesEndpointCandidates) {
            try {
                const response = await fetch(endpoint);
                if (!response.ok) continue;
                const result = await response.json();
                const rates = result.rates || {};
                const groups = [
                    [locationSelects.pickup, rates.selfDriveDelivery],
                    [locationSelects.return, rates.selfDriveReturn]
                ];

                groups.forEach(([selects, options]) => {
                    if (!Array.isArray(options) || !options.length) return;
                    selects.forEach((select) => {
                        const currentValue = select.value;
                        select.innerHTML = '<option value="" disabled>-- Select Location --</option>';
                        options.forEach((option) => {
                            const optionElement = document.createElement('option');
                            optionElement.value = option.location;
                            optionElement.textContent = formatLocationRate(option.location, option.rate);
                            select.appendChild(optionElement);
                        });
                        select.value = currentValue;
                    });
                });
                break;
            } catch (error) {
                if (DEBUG) console.warn('Self-drive location rates unavailable:', error);
            }
        }
    }

    async function loadSelfDriveVehicleRates() {
        const fleetCards = document.querySelectorAll('.fleet-card[data-rate-vehicle]');
        if (!fleetCards.length) return;

        const normalizeVehicleName = (value) => String(value || '').trim().toLowerCase();

        for (const endpoint of ratesEndpointCandidates) {
            try {
                const response = await fetch(endpoint);
                if (!response.ok) continue;
                const result = await response.json();
                const vehicleRates = result.rates?.selfDrive;
                if (!Array.isArray(vehicleRates)) continue;

                const ratesByVehicle = new Map(
                    vehicleRates.map((rate) => [normalizeVehicleName(rate.vehicle), rate.dailyRate])
                );

                fleetCards.forEach((card) => {
                    const priceElement = card.querySelector('[data-fleet-price]');
                    const dailyRate = ratesByVehicle.get(normalizeVehicleName(card.dataset.rateVehicle));
                    if (!priceElement || dailyRate === undefined) return;
                    priceElement.innerHTML = `Starting at <strong>₱${Number(dailyRate).toLocaleString('en-PH')}/day</strong>`;
                });
                break;
            } catch (error) {
                if (DEBUG) console.warn('Self-drive vehicle rates unavailable:', error);
            }
        }
    }

    loadSelfDriveLocationRates();
    loadSelfDriveVehicleRates();

    const steps = document.querySelectorAll('.form-step');
    const stepIndicators = document.querySelectorAll('.step');
    const prevBtn = document.getElementById('prev-btn');
    const nextBtn = document.getElementById('next-btn');
    const submitBtn = document.querySelector('.submit-booking-btn');
    const bookingForm = document.querySelector('.booking-form');
    
    let currentStep = 0;

    // Conditional elements
    const typeSelfDrive = document.getElementById('type-self-drive');
    const typeWithDriver = document.getElementById('type-with-driver');
    const driverOptions = document.getElementById('options-with-driver');
    const driverSelect = document.getElementById('driver-service');
    const pickupLocationSelect = hasSelfDriveLocationForm ? document.getElementById('pickup_address') : null;
    const pickupManualInput = isLandingBookingForm ? document.getElementById('pickup_address_manual') : null;

    // Conditional Fields based on Choice
    const selfDriveFields = document.querySelectorAll('.self-drive-only');
    const withDriverFields = document.querySelectorAll('.with-driver-only');

    function updateFormSteps() {
        // Show/Hide steps layout
        steps.forEach((step, index) => {
            if (index === currentStep) {
                step.classList.add('form-step--active');
                step.style.display = 'flex'; // Siguradong litaw sa mobile flex layout
            } else {
                step.classList.remove('form-step--active');
                step.style.display = 'none';
            }
        });

        // Update step indicator classes
        stepIndicators.forEach((indicator, index) => {
            if (index <= currentStep) {
                indicator.classList.add('step--active');
            } else {
                indicator.classList.remove('step--active');
            }
        });

        // Navigation button conditional renders
        if (currentStep === 0) {
            if (prevBtn) {
                prevBtn.disabled = true;
                prevBtn.style.display = 'none';
            }
        } else {
            if (prevBtn) {
                prevBtn.disabled = false;
                prevBtn.style.display = 'block';
            }
        }

        if (currentStep === steps.length - 1) {
            if (nextBtn) nextBtn.style.display = 'none';
            if (submitBtn) submitBtn.style.display = 'block';
        } else {
            if (nextBtn) nextBtn.style.display = 'block';
            if (submitBtn) submitBtn.style.display = 'none';
        }
        
        // Auto-scroll pabalik sa taas ng form para sa mobile view kapag nag-next
        const bookingSection = document.querySelector('.booking-section');
        if (bookingSection) {
            bookingSection.scrollIntoView({ behavior: 'smooth' });
        }
    }

    // Input validations engine per step
    function validateStepInputs() {
        const activeStepFields = steps[currentStep].querySelectorAll('input[required], select[required], textarea[required]');
        let isValid = true;

        activeStepFields.forEach(field => {
            // Check if element is part of hidden parent logic
            const isSelfDriveHidden = field.closest('.self-drive-only') && typeWithDriver && typeWithDriver.checked;
            const isWithDriverHidden = field.closest('.with-driver-only') && typeSelfDrive && typeSelfDrive.checked;
            const isServiceSelectHidden = field.id === 'driver-service' && typeSelfDrive && typeSelfDrive.checked;

            if (isSelfDriveHidden || isWithDriverHidden || isServiceSelectHidden) {
                return; // Skip hidden logic fields
            }

            if (field.type === 'radio') {
                const checkedRadio = steps[currentStep].querySelector(`input[name="${field.name}"]:checked`);
                if (!checkedRadio) {
                    isValid = false;
                }
            } else if (!field.value.trim()) {
                isValid = false;
                field.style.borderColor = '#ef4444'; // Pula kapag kulang
            } else {
                field.style.borderColor = '#cbd5e1';
            }
        });

        return isValid;
    }

    function attachFieldRecoveryListeners() {
        const formFields = bookingForm.querySelectorAll('input[required], select[required], textarea[required]');

        formFields.forEach(field => {
            field.addEventListener('input', () => {
                if (field.value.trim()) {
                    field.style.borderColor = '#cbd5e1';
                }
            });

            field.addEventListener('change', () => {
                if (field.value.trim()) {
                    field.style.borderColor = '#cbd5e1';
                }
            });
        });
    }

    function setSubmitLoading(isLoading) {
        if (!submitBtn) return;
        submitBtn.disabled = isLoading;
        submitBtn.textContent = isLoading ? 'Sending...' : 'Submit Booking Request';
    }

    // Step 2 Radio logic updates
    function handleRentalTypeChange() {
        if (!typeWithDriver || !typeSelfDrive) return;

        if (typeWithDriver.checked) {
            if (driverOptions) driverOptions.style.display = 'block';
            if (driverSelect) driverSelect.setAttribute('required', 'required');
            
            selfDriveFields.forEach(el => el.style.display = 'none');
            withDriverFields.forEach(el => el.style.display = 'flex');

            if (pickupLocationSelect && pickupManualInput) {
                pickupLocationSelect.disabled = true;
                pickupLocationSelect.hidden = true;
                pickupLocationSelect.removeAttribute('required');
                pickupLocationSelect.removeAttribute('name');
                pickupManualInput.disabled = false;
                pickupManualInput.hidden = false;
                pickupManualInput.name = 'pickup_address';
                pickupManualInput.required = true;
            }
            
            const returnDate = document.getElementById('return_date');
            const returnTime = document.getElementById('return_time');
            const returnAddress = document.getElementById('return_address');
            const passengers = document.getElementById('passengers');
            const nameLabel = document.getElementById('name-label');

            if (returnDate) returnDate.removeAttribute('required');
            if (returnTime) returnTime.removeAttribute('required');
            if (returnAddress) returnAddress.removeAttribute('required');
            if (passengers) passengers.setAttribute('required', 'required');
            if (nameLabel) nameLabel.innerText = "Name *";
        } else if (typeSelfDrive.checked) {
            if (driverOptions) driverOptions.style.display = 'none';
            if (driverSelect) driverSelect.removeAttribute('required');

            selfDriveFields.forEach(el => el.style.display = 'flex');
            withDriverFields.forEach(el => el.style.display = 'none');

            if (pickupLocationSelect && pickupManualInput) {
                pickupManualInput.disabled = true;
                pickupManualInput.removeAttribute('required');
                pickupManualInput.removeAttribute('name');
                pickupManualInput.hidden = true;
                pickupLocationSelect.disabled = false;
                pickupLocationSelect.hidden = false;
                pickupLocationSelect.name = 'pickup_address';
                pickupLocationSelect.setAttribute('required', 'required');
            }

            const returnDate = document.getElementById('return_date');
            const returnTime = document.getElementById('return_time');
            const returnAddress = document.getElementById('return_address');
            const passengers = document.getElementById('passengers');
            const nameLabel = document.getElementById('name-label');

            if (returnDate) returnDate.setAttribute('required', 'required');
            if (returnTime) returnTime.setAttribute('required', 'required');
            if (returnAddress) returnAddress.setAttribute('required', 'required');
            if (passengers) passengers.removeAttribute('required');
            if (nameLabel) nameLabel.innerText = "Name / Driver's Name *";
        }
    }

    if (typeSelfDrive && typeWithDriver) {
        typeSelfDrive.addEventListener('change', handleRentalTypeChange);
        typeWithDriver.addEventListener('change', handleRentalTypeChange);
    }

    // Dynamic min attributes for date inputs: prevent selecting past dates
    const pickupDateInput = document.getElementsByName('pickup_date')[0];
    const returnDateInput = document.getElementById('return_date');

    if (pickupDateInput) {
        const ngayon = new Date();
        const taon = ngayon.getFullYear();
        const buwan = String(ngayon.getMonth() + 1).padStart(2, '0');
        const araw = String(ngayon.getDate()).padStart(2, '0');
        const formatNaPetsa = `${taon}-${buwan}-${araw}`;

        // Set pickup min to today
        pickupDateInput.min = formatNaPetsa;

        // If there's already a pickup value, ensure return min follows it
        if (returnDateInput && pickupDateInput.value) {
            returnDateInput.min = pickupDateInput.value;
        }

        // When pickup changes, update return.min and clear invalid return date
        pickupDateInput.addEventListener('change', function() {
            if (returnDateInput) {
                returnDateInput.min = this.value;
                if (returnDateInput.value && returnDateInput.value < this.value) {
                    returnDateInput.value = '';
                }
            }
        });
    }

    if (nextBtn) {
        nextBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (validateStepInputs()) {
                if (currentStep < steps.length - 1) {
                    currentStep++;
                    updateFormSteps();
                }
            } else {
                alert('Mangyaring punan ang lahat ng kinakailangang field (*) bago magpatuloy.');
            }
        });
    }

    if (prevBtn) {
        prevBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (currentStep > 0) {
                currentStep--;
                updateFormSteps();
            }
        });
    }

    // ==========================================
    // PINAGSAMANG SUBMIT AT BACKEND CONNECTION LOGIC
    // ==========================================
    if (bookingForm) {
        attachFieldRecoveryListeners();
        attachBookingContactRecoveryListeners(bookingForm);

        bookingForm.addEventListener('submit', async function(e) {
            e.preventDefault();

            if (!validateBookingContactFields(bookingForm)) {
                return;
            }

            if (!validateStepInputs()) {
                alert('Pakikumpleto ang mga kulang na impormasyon.');
                return;
            }

            // Client-side date validations: pickup must be >= today; return (for self-drive) must be >= pickup
            const pickupField = document.getElementsByName('pickup_date')[0];
            const returnField = document.getElementById('return_date');
            const selectedRentalTypeRadio = document.querySelector('input[name="rental_type"]:checked');
            const rentalTypeValue = selectedRentalTypeRadio ? selectedRentalTypeRadio.value : '';

            if (pickupField) {
                const pickupVal = pickupField.value;
                const today = new Date();
                today.setHours(0,0,0,0);
                const pickupDateObj = pickupVal ? new Date(pickupVal) : null;

                if (!pickupVal || !pickupDateObj || isNaN(pickupDateObj.getTime())) {
                    alert('Pakilagay ang tamang Pick-up date.');
                    pickupField.style.borderColor = '#ef4444';
                    return;
                }
                pickupDateObj.setHours(0,0,0,0);
                if (pickupDateObj < today) {
                    alert('Pick-up date must be today or a future date.');
                    pickupField.style.borderColor = '#ef4444';
                    return;
                }

                if (rentalTypeValue === 'self-drive' && returnField) {
                    const returnVal = returnField.value;
                    const returnDateObj = returnVal ? new Date(returnVal) : null;
                    if (!returnVal || !returnDateObj || isNaN(returnDateObj.getTime())) {
                        alert('Para sa Self-Drive, pakilagay ang tamang Return date.');
                        returnField.style.borderColor = '#ef4444';
                        return;
                    }
                    returnDateObj.setHours(0,0,0,0);
                    if (returnDateObj < pickupDateObj) {
                        alert('Return date cannot be earlier than Pick-up date.');
                        returnField.style.borderColor = '#ef4444';
                        return;
                    }
                }
            }

            if (!bookingForm.checkValidity()) {
                bookingForm.reportValidity();
                return;
            }

            // Execute reCAPTCHA v3 before submitting
            let recaptchaToken = '';
            try {
                const RECAPTCHA_SITE_KEY = 'YOUR_RECAPTCHA_SITE_KEY';
                if (typeof grecaptcha !== 'undefined' && RECAPTCHA_SITE_KEY && RECAPTCHA_SITE_KEY !== 'YOUR_RECAPTCHA_SITE_KEY') {
                    recaptchaToken = await grecaptcha.execute(RECAPTCHA_SITE_KEY, { action: 'submit_booking' });
                    document.getElementById('recaptchaToken').value = recaptchaToken;
                } else {
                    if (DEBUG) console.log('reCAPTCHA skipped (no valid site key or grecaptcha not loaded)');
                }
            } catch (err) {
                console.warn('reCAPTCHA execution failed:', err);
            }

            const formData = new FormData(this);
            const bookingData = Object.fromEntries(formData.entries());
            const selectedRentalType = bookingData.rental_type || '';

            bookingData.rentalType = selectedRentalType;

            if (selectedRentalType === 'with-driver') {
                bookingData.serviceOption = bookingData.driver_service || '';
            } else {
                bookingData.serviceOption = '—';
            }

            // Normalize vehicle field name to backend expected `vehicleType` (frontend uses `vehicle_type`)
            if (!bookingData.vehicleType) {
                if (bookingData.vehicle_type) bookingData.vehicleType = bookingData.vehicle_type;
                else if (bookingData.vehicle) bookingData.vehicleType = bookingData.vehicle;
            }

            try {
                setSubmitLoading(true);

                // Use same-origin API path so Vercel rewrite handles forwarding to backend.
                const response = await fetch(BOOKING_API_ENDPOINT, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(bookingData)
                });

                let result = {};
                try {
                    result = await response.json();
                } catch (jsonError) {
                    result = {};
                }

                if (response.ok && result.success) {
                    alert(`Thank you! Your booking request ${result.booking.ref} has been submitted.`);
                    this.reset();
                    window.location.reload(); // I-refresh ang layout para bumalik sa Step 1
                } else {
                    const serverMessage = result.error || `HTTP ${response.status}`;
                    alert('May error sa server: ' + serverMessage);
                }
            } catch (error) {
                console.error('Error submitting to backend:', error);
                alert('Unable to connect to the server. Please try again shortly or check the deployed API service.');
            } finally {
                setSubmitLoading(false);
            }
        });
    }

    // Initialize layout setup state
    updateFormSteps();
});

// ==========================================
// FLEET VEHICLE FILTER ENGINE (SEDAN, MPV, EV)
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const contactForm = document.querySelector('.contact-form');
    const contactSubmitBtn = document.querySelector('.contact-submit-btn');
    const contactStatus = document.getElementById('contact-form-status');
    let cooldownIntervalId = null;
    let cooldownUntil = 0;

    if (!contactForm) return;

    function setContactSubmitLoading(isLoading, label) {
        if (!contactSubmitBtn) return;
        contactSubmitBtn.disabled = isLoading;
        contactSubmitBtn.textContent = label || (isLoading ? 'Sending...' : 'Submit Inquiry');
    }

    function showContactStatus(message, type) {
        if (!contactStatus) return;
        contactStatus.textContent = message;
        contactStatus.className = `contact-form-status is-${type}`;
    }

    function clearContactStatus() {
        if (!contactStatus) return;
        contactStatus.textContent = '';
        contactStatus.className = 'contact-form-status';
    }

    function clearFieldErrors() {
        const fields = contactForm.querySelectorAll('input, textarea');
        fields.forEach((field) => {
            field.classList.remove('input-error');
        });

        const errorMessages = contactForm.querySelectorAll('.field-error');
        errorMessages.forEach((msg) => msg.remove());
    }

    function setFieldError(field, message) {
        if (!field) return;
        field.classList.add('input-error');

        const group = field.closest('.partner-input-group');
        if (!group) return;

        const existingError = group.querySelector('.field-error');
        if (existingError) {
            existingError.textContent = message;
            return;
        }

        const errorEl = document.createElement('small');
        errorEl.className = 'field-error';
        errorEl.textContent = message;
        group.appendChild(errorEl);
    }

    function validateContactForm(formValues) {
        clearFieldErrors();

        const nameField = contactForm.querySelector('[name="customer_name"]');
        const emailField = contactForm.querySelector('[name="customer_email"]');
        const contactField = contactForm.querySelector('[name="customer_contact"]');
        const messageField = contactForm.querySelector('[name="customer_message"]');

        let isValid = true;

        const name = (formValues.customer_name || '').trim();
        const email = (formValues.customer_email || '').trim();
        const contact = (formValues.customer_contact || '').trim();
        const message = (formValues.customer_message || '').trim();

        if (!name || name.length < 2) {
            setFieldError(nameField, 'Please enter your full name.');
            isValid = false;
        }

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setFieldError(emailField, 'Please enter a valid email address.');
            isValid = false;
        }

        const normalizedContact = contact.replace(/[^\d+]/g, '');
        if (!contact || !/^(\+\d{7,15}|0\d{7,14})$/.test(normalizedContact)) {
            setFieldError(contactField, 'Enter a valid international phone number.');
            isValid = false;
        }

        if (!message || message.length < 5) {
            setFieldError(messageField, 'Please enter at least 5 characters.');
            isValid = false;
        }

        return isValid;
    }

    function startSubmitCooldown(seconds) {
        if (!contactSubmitBtn) return;

        cooldownUntil = Date.now() + (seconds * 1000);
        if (cooldownIntervalId) clearInterval(cooldownIntervalId);

        setContactSubmitLoading(true, `Sent. Wait ${seconds}s`);

        cooldownIntervalId = setInterval(() => {
            const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
            if (remaining <= 0) {
                clearInterval(cooldownIntervalId);
                cooldownIntervalId = null;
                setContactSubmitLoading(false, 'Submit Inquiry');
                return;
            }
            setContactSubmitLoading(true, `Sent. Wait ${remaining}s`);
        }, 250);
    }

    contactForm.addEventListener('submit', async function(e) {
        e.preventDefault();

        if (Date.now() < cooldownUntil) {
            const remaining = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
            showContactStatus(`Please wait ${remaining}s before submitting again.`, 'error');
            return;
        }

        const formData = new FormData(this);
        const contactData = Object.fromEntries(formData.entries());

        clearContactStatus();
        if (!validateContactForm(contactData)) {
            showContactStatus('Please fix the highlighted fields and try again.', 'error');
            return;
        }

        const payload = {
            ...contactData,
            partner_name: contactData.partner_name || contactData.customer_name || '',
            partner_email: contactData.partner_email || contactData.customer_email || '',
            partner_contact: contactData.partner_contact || contactData.customer_contact || '',
            partner_message: contactData.partner_message || contactData.customer_message || '',
            name: contactData.customer_name || contactData.partner_name || '',
            email: contactData.customer_email || contactData.partner_email || '',
            contact: contactData.customer_contact || contactData.partner_contact || '',
            message: contactData.customer_message || contactData.partner_message || ''
        };

        try {
            setContactSubmitLoading(true);

            const response = await fetch('/api/contact', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            });

            const rawBody = await response.text();
            let result = {};
            try {
                result = rawBody ? JSON.parse(rawBody) : {};
            } catch {
                result = { raw: rawBody };
            }

            if (response.ok && result.success) {
                showContactStatus(result.message || 'Inquiry submitted successfully.', 'success');
                this.reset();
                clearFieldErrors();
                startSubmitCooldown(8);
            } else {
                const serverMessage = result.error || result.message || result.raw || 'Failed to submit inquiry.';
                showContactStatus(`Request failed (${response.status}): ${serverMessage}`, 'error');
                console.error('Contact form request failed:', {
                    status: response.status,
                    response: result
                });
            }
        } catch (error) {
            console.error('Error submitting contact form:', error);
            showContactStatus('Unable to connect to the server.', 'error');
        } finally {
            if (Date.now() >= cooldownUntil) {
                setContactSubmitLoading(false, 'Submit Inquiry');
            }
        }
    });

    const contactFields = contactForm.querySelectorAll('input, textarea');
    contactFields.forEach((field) => {
        field.addEventListener('input', () => {
            field.classList.remove('input-error');
            const group = field.closest('.partner-input-group');
            const err = group ? group.querySelector('.field-error') : null;
            if (err) err.remove();
            clearContactStatus();
        });
    });
});

document.addEventListener('DOMContentLoaded', () => {
    const tabs = document.querySelectorAll('.tab-btn');
    const cards = document.querySelectorAll('.fleet-card');

    if (tabs.length > 0 && cards.length > 0) {
        tabs.forEach(tab => {
            tab.addEventListener('click', function (e) {
                e.preventDefault();

                tabs.forEach(t => t.classList.remove('active'));
                this.classList.add('active');

                const filterValue = this.getAttribute('data-filter');

                cards.forEach(card => {
                    const category = card.getAttribute('data-category');

                    if (filterValue === 'all' || category === filterValue) {
                        card.style.display = 'flex'; 
                    } else {
                        card.style.display = 'none'; 
                    }
                });
            });
        });
    }
});

document.addEventListener('DOMContentLoaded', () => {
    const plannerFrom = document.getElementById('plannerFrom');
    const plannerDate = document.getElementById('plannerDate');
    const plannerTime = document.getElementById('plannerTime');
    const plannerSwitch = document.getElementById('plannerSwitch');
    const plannerDirectionLabel = document.getElementById('plannerDirectionLabel');
    const destinationPicker = document.getElementById('destinationPicker');
    const destinationPickerTrigger = document.getElementById('destinationPickerTrigger');
    const provinceButtonsWrap = destinationPicker?.querySelector('.destination-col--province');
    const cityOptionsWrap = document.getElementById('cityOptions');
    const cityColumnTitle = document.getElementById('cityColumnTitle');
    const plannerContinueBtn = document.getElementById('plannerContinueBtn');
    const routeQuickButtons = document.querySelectorAll('.airport-select-route');
    const RATES_API_BASES = ['http://127.0.0.1:3000/api', 'http://localhost:3000/api', '/api', 'https://api.mayonrentacar.com.ph/api'];

    const modal = document.getElementById('airportWizardModal');
    const modalOverlay = document.getElementById('airportWizardOverlay');
    const modalClose = document.getElementById('airportWizardClose');
    const wizardStatus = document.getElementById('airportWizardStatus');
    const wizardForm = document.getElementById('airportWizardForm');
    const wizardStep1Continue = document.getElementById('airportStep1Continue');
    const wizardStep2Back = document.getElementById('airportStep2Back');
    const wizardSubmitBtn = document.getElementById('airportWizardSubmit');
    const wizardRoutePreview = document.getElementById('wizardRoutePreview');
    const wizardTransferType = document.getElementById('wizardTransferType');
    const wizardEstimatedPrice = document.getElementById('wizardEstimatedPrice');
    const wizardPickupGroup = document.getElementById('wizardPickupGroup');
    const wizardDropoffGroup = document.getElementById('wizardDropoffGroup');
    const wizardPickup = document.getElementById('wizardPickup');
    const wizardDropoff = document.getElementById('wizardDropoff');

    if (!plannerFrom || !plannerDate || !plannerTime || !destinationPicker || !wizardForm || !modal) return;
    attachBookingContactRecoveryListeners(wizardForm);

    const isLocalDevelopment = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const BOOKING_API_ENDPOINT = isLocalDevelopment ? 'http://127.0.0.1:3000/api/bookings' : '/api/bookings';
    const fixedOrigin = plannerFrom.dataset.fixedOrigin || plannerFrom.value || 'Bicol International Airport';
    const outLabel = plannerFrom.dataset.outLabel || 'Airport Transfer Out (Airport to City)';
    const inLabel = plannerFrom.dataset.inLabel || 'Airport Transfer In (City to Airport)';
    const servicePrefix = plannerFrom.dataset.servicePrefix || 'Airport Transfer';

    const DEFAULT_PROVINCE_CITIES = {
        'Albay': ['Legazpi', 'Daraga', 'Tabaco', 'Sto. Domingo', 'Ligao', 'Polangui', 'Guinobatan', 'Bacacay'],
        'Sorsogon': ['Sorsogon City', 'Pilar', 'Bulan', 'Gubat', 'Bacon', 'Irosin', 'Donsol'],
        'Camarines Sur': ['Naga', 'Iriga City', 'Pili', 'Nabua', 'Libmanan', 'Sipocot', 'Baao']
    };

    let provinceCities = {};

    const baseFare = {
        'Albay|Legazpi': 750,
        'Albay|Daraga': 750,
        'Albay|Tabaco': 2000,
        'Sorsogon|Pilar': 1800,
        'Sorsogon|Sorsogon City': 2500,
        'Camarines Sur|Naga': 4800,
        'Camarines Sur|Iriga City': 4000,
        'Albay|Ligao': 1100,
        'Sorsogon|Bulan': 2800
    };

    let liveAirportRates = [];
    let liveInboundOutboundRates = [];

    let selectedProvince = 'Albay';
    let selectedCity = '';
    let isTransferOut = true;
    let currentStep = 1;

    function toggleDestinationPicker() {
        destinationPicker.hidden = !destinationPicker.hidden;
    }

    function getBaseFare(province, city) {
        const key = `${province}|${city}`;
        return baseFare[key] || 1800;
    }

    function getCurrentRouteCategory() {
        const routeCategory = String(plannerFrom.dataset.routeCategory || '').trim();
        if (routeCategory === 'inboundOutbound') {
            return 'inboundOutbound';
        }
        if (routeCategory === 'airportTransfers') {
            return 'airportTransfers';
        }

        const prefix = String(plannerFrom.dataset.servicePrefix || '').toLowerCase();
        if (prefix.includes('inbound') || prefix.includes('outbound')) {
            return 'inboundOutbound';
        }
        return 'airportTransfers';
    }

    function getLiveRouteArray(category) {
        return category === 'inboundOutbound' ? liveInboundOutboundRates : liveAirportRates;
    }

    function toLowerTrim(value) {
        return String(value || '').trim().toLowerCase();
    }

    function normalizeTitleCase(value) {
        return String(value || '')
            .trim()
            .toLowerCase()
            .replace(/\b\w/g, (ch) => ch.toUpperCase());
    }

    function sortProvinceKeys(keys) {
        const preferredOrder = ['Albay', 'Sorsogon', 'Camarines Sur'];
        return [...keys].sort((a, b) => {
            const aIndex = preferredOrder.indexOf(a);
            const bIndex = preferredOrder.indexOf(b);
            const aRank = aIndex === -1 ? Number.MAX_SAFE_INTEGER : aIndex;
            const bRank = bIndex === -1 ? Number.MAX_SAFE_INTEGER : bIndex;
            if (aRank !== bRank) return aRank - bRank;
            return a.localeCompare(b);
        });
    }

    function getProvinceButtons() {
        return destinationPicker.querySelectorAll('.province-btn');
    }

    function cloneDefaultProvinceCities() {
        const copy = {};
        Object.entries(DEFAULT_PROVINCE_CITIES).forEach(([province, cities]) => {
            copy[province] = [...cities];
        });
        return copy;
    }

    function buildProvinceCitiesFromLiveRates(routes) {
        const map = {};
        (routes || []).forEach((route) => {
            const province = normalizeTitleCase(route?.province);
            const destination = normalizeTitleCase(route?.destination);
            if (!province || !destination) return;

            if (!map[province]) map[province] = [];
            if (!map[province].some((city) => toLowerTrim(city) === toLowerTrim(destination))) {
                map[province].push(destination);
            }
        });

        Object.keys(map).forEach((province) => {
            map[province].sort((a, b) => a.localeCompare(b));
        });

        return map;
    }

    function renderProvinceButtons() {
        if (!provinceButtonsWrap) return;

        const provinceKeys = sortProvinceKeys(Object.keys(provinceCities));
        provinceButtonsWrap.querySelectorAll('.province-btn').forEach((button) => button.remove());

        provinceKeys.forEach((province, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `province-btn${province === selectedProvince || (!selectedProvince && index === 0) ? ' is-active' : ''}`;
            button.dataset.province = province;
            button.textContent = province;
            button.addEventListener('click', () => {
                getProvinceButtons().forEach((item) => item.classList.remove('is-active'));
                button.classList.add('is-active');
                selectedCity = '';
                renderCities(province);
                updatePlannerDirection();
                updateWizardPreview();
            });
            provinceButtonsWrap.appendChild(button);
        });

        if (!selectedProvince || !provinceCities[selectedProvince]) {
            selectedProvince = provinceKeys[0] || 'Albay';
        }
    }

    function syncActiveProvinceButton() {
        getProvinceButtons().forEach((item) => {
            item.classList.toggle('is-active', item.dataset.province === selectedProvince);
        });
    }

    async function refreshAirportPickerData() {
        const previousProvince = selectedProvince;
        const previousCity = selectedCity;
        const routeCategory = getCurrentRouteCategory();

        const loadedFromApi = await loadLiveRouteRates(routeCategory);
        provinceCities = loadedFromApi
            ? buildProvinceCitiesFromLiveRates(routeCategory === 'airportTransfers' ? liveAirportRates : liveInboundOutboundRates)
            : (routeCategory === 'airportTransfers' ? cloneDefaultProvinceCities() : {});
        renderProvinceButtons();

        const allProvinces = sortProvinceKeys(Object.keys(provinceCities));
        if (!allProvinces.length) {
            selectedProvince = 'Albay';
            selectedCity = '';
            renderCities(selectedProvince);
            updatePlannerDirection();
            updateWizardPreview();
            return;
        }

        selectedProvince = provinceCities[previousProvince] ? previousProvince : allProvinces[0];
        syncActiveProvinceButton();
        renderCities(selectedProvince);

        const matchedCity = (provinceCities[selectedProvince] || []).find((city) => toLowerTrim(city) === toLowerTrim(previousCity));
        selectedCity = matchedCity || '';

        if (selectedCity) {
            renderCities(selectedProvince);
        }

        updatePlannerDirection();
        updateWizardPreview();
    }

    function upsertLiveRouteRate(route, category = 'airportTransfers') {
        const province = String(route?.province || '').trim();
        const destination = String(route?.destination || '').trim();
        if (!province || !destination) return;

        const routes = category === 'inboundOutbound' ? liveInboundOutboundRates : liveAirportRates;
        const matchIndex = routes.findIndex((item) =>
            toLowerTrim(item.province) === toLowerTrim(province) &&
            toLowerTrim(item.destination) === toLowerTrim(destination)
        );

        const normalized = {
            province,
            destination,
            sedan: Number(route.sedan) || 0,
            mpv: Number(route.mpv) || 0,
            ev: Number(route.ev) || 0
        };

        if (matchIndex >= 0) {
            routes[matchIndex] = normalized;
        } else {
            routes.push(normalized);
        }

        if (category === 'inboundOutbound') {
            liveInboundOutboundRates = routes;
        } else {
            liveAirportRates = routes;
        }
    }

    async function loadLiveRouteRates(category) {
        for (const base of RATES_API_BASES) {
            try {
                const response = await fetch(`${base}/rates`);
                if (!response.ok) continue;
                const payload = await response.json();
                if (!payload?.success || !Array.isArray(payload?.rates?.[category])) continue;

                const routes = payload.rates[category].map((item) => ({
                    province: item.province,
                    destination: item.destination,
                    sedan: Number(item.sedan) || 0,
                    mpv: Number(item.mpv) || 0,
                    ev: Number(item.ev) || 0
                }));

                if (category === 'inboundOutbound') {
                    liveInboundOutboundRates = routes;
                } else {
                    liveAirportRates = routes;
                }

                return true;
            } catch (_) {
                // ignore and try the next base URL
            }
        }

        if (category === 'inboundOutbound') {
            liveInboundOutboundRates = [];
        } else {
            liveAirportRates = [];
        }
        return false;
    }

    function getLiveRoute(province, city, category = 'airportTransfers') {
        const routes = category === 'inboundOutbound' ? liveInboundOutboundRates : liveAirportRates;
        const normProvince = toLowerTrim(province);
        const normCity = toLowerTrim(city);
        if (!normProvince || !normCity || !routes.length) return null;

        const exact = routes.find((item) =>
            toLowerTrim(item.province) === normProvince &&
            toLowerTrim(item.destination) === normCity
        );
        if (exact) return exact;

        return routes.find((item) =>
            toLowerTrim(item.province) === normProvince &&
            (toLowerTrim(item.destination).includes(normCity) || normCity.includes(toLowerTrim(item.destination)))
        ) || null;
    }

    function getRouteFares(province, city) {
        const category = getCurrentRouteCategory();
        const liveRoute = getLiveRoute(province, city, category);
        if (liveRoute) {
            return {
                sedan: Number(liveRoute.sedan) || 0,
                mpv: Number(liveRoute.mpv) || 0,
                ev: Number(liveRoute.ev) || 0
            };
        }

        const fallbackSedan = getBaseFare(province, city);
        return {
            sedan: fallbackSedan,
            mpv: Math.round(fallbackSedan * 1.2),
            ev: Math.round(fallbackSedan * 1.35)
        };
    }

    function getEstimateForVehicle(province, city, vehicleType) {
        const fares = getRouteFares(province, city);
        if (vehicleType === 'MPV') return fares.mpv;
        if (vehicleType === 'Electric MPV') return fares.ev;
        return fares.sedan;
    }

    function groupRoutesByProvince(routes) {
        return (routes || []).reduce((acc, route) => {
            const province = normalizeTitleCase(route.province);
            if (!province) return acc;
            acc[province] = acc[province] || [];
            acc[province].push(route);
            return acc;
        }, {});
    }

    async function renderInboundOutboundRouteCards() {
        const cardsContainer = document.getElementById('inboundOutboundRouteCards');
        if (!cardsContainer) return;

        const routeCategory = getCurrentRouteCategory();
        await loadLiveRouteRates(routeCategory);
        const routes = getLiveRouteArray(routeCategory) || [];

        if (!routes.length) {
            cardsContainer.innerHTML = `
                <div class="airport-rate-placeholder">
                    <h3>No inbound/outbound routes are available yet.</h3>
                    <p>Please check back later or contact us for custom routing.</p>
                </div>
            `;
            return;
        }

        const grouped = groupRoutesByProvince(routes);
        cardsContainer.innerHTML = Object.entries(grouped)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([province, provinceRoutes]) => `
                <article class="airport-region-card">
                    <h2>${province}</h2>
                    <ul class="airport-rate-list">
                        ${provinceRoutes.map((route) => `
                            <li>
                                <h3>${plannerFrom.dataset.fixedOrigin} to ${route.destination}</h3>
                                <p>Starting fare for one-way transfer.</p>
                                <strong>From PHP ${Number(route.sedan).toLocaleString()}</strong>
                                <button type="button" class="airport-card-book airport-select-route" data-route-category="${routeCategory}" data-province="${province}" data-city="${route.destination}" data-fare-sedan="${route.sedan}" data-fare-mpv="${route.mpv}" data-fare-ev="${route.ev}">Book Now</button>
                            </li>
                        `).join('')}
                    </ul>
                </article>
            `).join('');
    }

    function setWizardStatus(message, type) {
        if (!wizardStatus) return;
        wizardStatus.textContent = message;
        wizardStatus.className = `contact-form-status is-${type}`;
    }

    function clearWizardStatus() {
        if (!wizardStatus) return;
        wizardStatus.textContent = '';
        wizardStatus.className = 'contact-form-status';
    }

    function setSubmitLoading(isLoading) {
        if (!wizardSubmitBtn) return;
        wizardSubmitBtn.disabled = isLoading;
        wizardSubmitBtn.textContent = isLoading ? 'Sending...' : 'Submit Booking';
    }

    function updatePlannerDirection() {
        plannerFrom.value = isTransferOut ? fixedOrigin : (selectedCity ? `${selectedCity}, ${selectedProvince}` : 'Select Destination First');
        destinationPickerTrigger.textContent = isTransferOut
            ? (selectedCity ? `${selectedCity}, ${selectedProvince}` : 'Select Destination')
            : fixedOrigin;
        plannerDirectionLabel.textContent = isTransferOut
            ? `Transfer Type: ${outLabel}`
            : `Transfer Type: ${inLabel}`;
    }

    function updateWizardPreview() {
        const routeText = selectedCity
            ? (isTransferOut
                ? `${fixedOrigin} to ${selectedCity}, ${selectedProvince}`
                : `${selectedCity}, ${selectedProvince} to ${fixedOrigin}`)
            : '-';

        if (wizardRoutePreview) wizardRoutePreview.textContent = routeText;
        if (wizardTransferType) wizardTransferType.textContent = isTransferOut ? outLabel : inLabel;

        const checkedVehicle = wizardForm.querySelector('input[name="vehicleType"]:checked');
        const vehicleType = checkedVehicle ? checkedVehicle.value : 'Sedan';
        const estimate = getEstimateForVehicle(selectedProvince, selectedCity || '', vehicleType);
        if (wizardEstimatedPrice) wizardEstimatedPrice.textContent = selectedCity ? `PHP ${estimate.toLocaleString()}` : 'PHP -';
    }

    function renderCities(province) {
        selectedProvince = province;
        const cities = provinceCities[province] || [];
        if (cityColumnTitle) cityColumnTitle.textContent = `${province} - Cities and Towns`;
        if (!cityOptionsWrap) return;

        cityOptionsWrap.innerHTML = '';
        cities.forEach((city) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `city-btn${city === selectedCity ? ' is-active' : ''}`;
            btn.textContent = city;
            btn.addEventListener('click', () => {
                selectedCity = city;
                destinationPicker.hidden = true;
                updatePlannerDirection();
                updateWizardPreview();
                renderCities(selectedProvince);
            });
            cityOptionsWrap.appendChild(btn);
        });
    }

    function updateWizardAddressFields() {
        if (isTransferOut) {
            wizardPickupGroup.style.display = 'none';
            wizardDropoffGroup.style.display = 'flex';
            wizardPickup.value = fixedOrigin;
            wizardPickup.required = false;
            wizardPickup.disabled = true;
            wizardDropoff.required = true;
            wizardDropoff.disabled = false;
            wizardDropoff.value = '';
            wizardDropoff.placeholder = `Drop-off in ${selectedCity || 'destination city'}`;
        } else {
            wizardPickupGroup.style.display = 'flex';
            wizardDropoffGroup.style.display = 'none';
            wizardDropoff.value = fixedOrigin;
            wizardDropoff.required = false;
            wizardDropoff.disabled = true;
            wizardPickup.required = true;
            wizardPickup.disabled = false;
            wizardPickup.value = '';
            wizardPickup.placeholder = `Pick-up in ${selectedCity || 'destination city'}`;
        }
    }

    function setStep(step) {
        currentStep = step;
        wizardForm.querySelectorAll('.airport-wizard-step').forEach((panel) => {
            panel.classList.toggle('is-active', panel.dataset.step === String(step));
        });
        modal.querySelectorAll('[data-step-indicator]').forEach((chip) => {
            chip.classList.toggle('is-active', chip.dataset.stepIndicator === String(step));
        });
    }

    function openModal() {
        modal.hidden = false;
        document.body.style.overflow = 'hidden';
        clearWizardStatus();
        updateWizardAddressFields();
        updateWizardPreview();
        setStep(1);
    }

    function closeModal() {
        modal.hidden = true;
        document.body.style.overflow = '';
        clearWizardStatus();
    }

    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    plannerDate.min = `${yyyy}-${mm}-${dd}`;

    destinationPickerTrigger.addEventListener('click', async (e) => {
        e.stopPropagation();

        if (!destinationPicker.hidden) {
            toggleDestinationPicker();
            return;
        }

        await refreshAirportPickerData();
        destinationPicker.hidden = false;
    });

    plannerFrom.addEventListener('click', async (e) => {
        e.stopPropagation();

        if (!destinationPicker.hidden) {
            toggleDestinationPicker();
            return;
        }

        await refreshAirportPickerData();
        destinationPicker.hidden = false;
    });

    plannerFrom.style.cursor = 'pointer';

    document.addEventListener('click', (e) => {
        if (destinationPicker.hidden) return;
        if (!destinationPicker.contains(e.target) && e.target !== destinationPickerTrigger && e.target !== plannerFrom) {
            destinationPicker.hidden = true;
        }
    });

    plannerSwitch.addEventListener('click', () => {
        if (!selectedCity) {
            setWizardStatus('Select destination first before switching transfer direction.', 'error');
            return;
        }
        clearWizardStatus();
        isTransferOut = !isTransferOut;
        destinationPicker.hidden = true;
        updatePlannerDirection();
        updateWizardAddressFields();
        updateWizardPreview();
    });

    function applyQuickRouteSelection(button) {
        const province = button?.dataset?.province;
        const city = button?.dataset?.city;
        if (!province || !city) return;

        const routeCategory = button?.dataset?.routeCategory || getCurrentRouteCategory();
        upsertLiveRouteRate({
            province,
            destination: city,
            sedan: Number(button.dataset.fareSedan || button.dataset.fare || 0),
            mpv: Number(button.dataset.fareMpv || 0),
            ev: Number(button.dataset.fareEv || 0)
        }, routeCategory);

        selectedProvince = normalizeTitleCase(province);
        selectedCity = normalizeTitleCase(city);
        getProvinceButtons().forEach((item) => {
            item.classList.toggle('is-active', item.dataset.province === selectedProvince);
        });
        renderCities(selectedProvince);
        updatePlannerDirection();
        updateWizardPreview();
        document.getElementById('airport-planner')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    routeQuickButtons.forEach((btn) => {
        btn.addEventListener('click', () => applyQuickRouteSelection(btn));
    });

    document.addEventListener('click', (event) => {
        const target = event.target.closest('.airport-select-route');
        if (!target) return;
        applyQuickRouteSelection(target);
    });

    plannerContinueBtn.addEventListener('click', () => {
        if (!selectedCity) {
            setWizardStatus('Please select your destination city/town.', 'error');
            return;
        }
        if (!plannerDate.value || !plannerTime.value) {
            setWizardStatus('Please choose transfer date and time.', 'error');
            return;
        }
        clearWizardStatus();
        openModal();
    });

    modalOverlay?.addEventListener('click', closeModal);
    modalClose?.addEventListener('click', closeModal);

    wizardForm.querySelectorAll('input[name="vehicleType"]').forEach((input) => {
        input.addEventListener('change', updateWizardPreview);
    });

    wizardStep1Continue?.addEventListener('click', () => {
        const vehicleChosen = wizardForm.querySelector('input[name="vehicleType"]:checked');
        const flightNumber = document.getElementById('wizardFlightNumber');
        const transferAddressOk = isTransferOut ? wizardDropoff.value.trim() : wizardPickup.value.trim();

        if (!vehicleChosen) {
            setWizardStatus('Please choose a vehicle type.', 'error');
            return;
        }
        if (flightNumber && flightNumber.required && !flightNumber.value.trim()) {
            setWizardStatus('Flight number is required.', 'error');
            return;
        }
        if (!transferAddressOk) {
            setWizardStatus(isTransferOut ? 'Please provide drop-off location.' : 'Please provide pick-up location.', 'error');
            return;
        }

        clearWizardStatus();
        setStep(2);
    });

    wizardStep2Back?.addEventListener('click', () => {
        clearWizardStatus();
        setStep(1);
    });

    wizardForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearWizardStatus();

        if (!validateBookingContactFields(wizardForm)) return;
        if (!wizardForm.checkValidity()) {
            wizardForm.reportValidity();
            return;
        }

        const formData = new FormData(wizardForm);
        const formValues = Object.fromEntries(formData.entries());
        const selectedVehicle = wizardForm.querySelector('input[name="vehicleType"]:checked');
        const vehicleType = selectedVehicle ? selectedVehicle.value : 'Sedan';
        const estimate = getEstimateForVehicle(selectedProvince, selectedCity, vehicleType);

        if (!formValues.client_name || !formValues.contact_no || !formValues.email) {
            setWizardStatus('Please complete client details.', 'error');
            return;
        }

        const route = isTransferOut
            ? `${fixedOrigin} to ${selectedCity}, ${selectedProvince}`
            : `${selectedCity}, ${selectedProvince} to ${fixedOrigin}`;

        const pickupAddress = isTransferOut ? fixedOrigin : (formValues.pickup_address || '—');
        const dropoffAddress = isTransferOut ? (formValues.dropoff_address || '—') : fixedOrigin;

        const payload = {
            client_name: formValues.client_name,
            contact_no: formValues.contact_no,
            email: formValues.email,
            area: selectedProvince,
            rentalType: 'with-driver',
            serviceOption: `${isTransferOut ? outLabel : inLabel} - ${route} (Est. PHP ${estimate.toLocaleString()})`,
            vehicleType: formValues.vehicleType || 'Sedan',
            passengers: formValues.passengers || '1',
            pickup_date: plannerDate.value,
            pickup_time: plannerTime.value,
            pickup_address: pickupAddress,
            website: formValues.website || '',
            itinerary: `Flight Number: ${formValues.flight_number || '—'} | Drop-off: ${dropoffAddress}`
        };

        try {
            setSubmitLoading(true);

            const response = await fetch(BOOKING_API_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const rawBody = await response.text();
            let result = {};
            try {
                result = rawBody ? JSON.parse(rawBody) : {};
            } catch {
                result = { raw: rawBody };
            }

            if (response.ok && result.success && result.booking) {
                setWizardStatus(`Booking submitted. Reference: ${result.booking.ref}`, 'success');
                wizardForm.reset();
                selectedCity = '';
                isTransferOut = true;
                renderCities(selectedProvince);
                updatePlannerDirection();
                updateWizardPreview();
                setTimeout(() => {
                    closeModal();
                }, 1200);
            } else {
                const msg = result.error || result.message || result.raw || `HTTP ${response.status}`;
                setWizardStatus(`Booking failed: ${msg}`, 'error');
            }
        } catch (error) {
            console.error('Airport wizard booking error:', error);
            setWizardStatus('Unable to connect to server. Please try again.', 'error');
        } finally {
            setSubmitLoading(false);
        }
    });

    wizardForm.querySelectorAll('input, select, textarea').forEach((field) => {
        field.addEventListener('input', clearWizardStatus);
        field.addEventListener('change', clearWizardStatus);
    });

    refreshAirportPickerData();
    if (document.getElementById('inboundOutboundRouteCards')) {
        renderInboundOutboundRouteCards();
    }
});

// --- NAV HIGHLIGHT (active link) ---
document.addEventListener('DOMContentLoaded', () => {
    const navLinks = document.querySelectorAll('.navbar__links');
    const current = window.location.pathname.split('/').pop() || 'index.html';
    navLinks.forEach(link => {
        const href = link.getAttribute('href') || '';
        if (href === current || (href === 'index.html' && current === '')) {
            link.classList.add('active');
        }
        // Also support anchors (e.g., #partner)
        if (href.startsWith('#') && window.location.hash === href) {
            link.classList.add('active');
        }

        // Close mobile menu after clicking a link
        link.addEventListener('click', () => {
            if (dropdownTriggers.includes(link)) {
                return;
            }

            if (menuLinks && menuLinks.classList.contains('active')) {
                syncMenuState(false);
            }
        });

        // Smooth scroll for anchors (skip bare '#' used by dropdown triggers)
        if (href.startsWith('#') && href.length > 1) {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const target = document.querySelector(href);
                if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        }
    });
});

// test update vercel production triggers