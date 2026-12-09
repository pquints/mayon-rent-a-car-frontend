// ========================================================
// AUTHENTICATION & AUTHORIZATION
// ========================================================
const DEBUG = localStorage.getItem('DEBUG') === 'true';
let currentUser = null;
let authToken = null;
let sessionReady = false;
let recoveryEmailInMemory = null;
let passwordResetTokenInMemory = null;
let recoveryCodeExpiresAt = null;
let recoveryCodeTimer = null;
const API_BASE_CANDIDATES = resolveApiBaseCandidates();
const ADMIN_VIEW_PATHS = {
    dashboard: '/bookings',
    financeManagement: '/finance',
    userManagement: '/users',
    vehicleManagement: '/fleet',
    vehicleApproval: '/fleet-approvals',
    accountSettings: '/settings',
    ratesManagement: '/rates',
    operationalReports: '/reports',
    activityLog: '/activity-log'
};
const ADMIN_VIEW_FALLBACKS = {
    details: 'dashboard',
    vehicleEdit: 'vehicleManagement'
};
const ADMIN_PATH_VIEWS = {
    ...Object.fromEntries(Object.entries(ADMIN_VIEW_PATHS).map(([view, path]) => [path, view])),
    '/admin': 'dashboard',
    '/admin/manage-bookings': 'dashboard',
    '/manage-bookings': 'dashboard',
    '/admin/fleet-approvals': 'vehicleApproval'
};
const SESSION_RESTORE_NOTICE_KEY = 'adminSessionRestoreNoticeShown';

function formatMoneyNumber(value) {
    const numericValue = Number.isFinite(Number(value)) ? Number(value) : 0;
    return numericValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatMoney(value) {
    return `₱${formatMoneyNumber(value)}`;
}

function supportsAdminCleanRoutes() {
    return window.location.hostname === 'app.mayonrentacar.com.ph';
}

function getAdminViewFromPath(pathname = window.location.pathname) {
    const normalizedPath = pathname.replace(/\/+$/, '') || '/';
    return ADMIN_PATH_VIEWS[normalizedPath] || null;
}

function getAdminPathForView(viewType) {
    const view = ADMIN_VIEW_PATHS[viewType] ? viewType : ADMIN_VIEW_FALLBACKS[viewType];
    return ADMIN_VIEW_PATHS[view] || ADMIN_VIEW_PATHS.dashboard;
}

function syncAdminRoute(viewType, replace = false) {
    if (!supportsAdminCleanRoutes()) return;

    const path = getAdminPathForView(viewType);
    if (window.location.pathname === path) return;

    const state = { view: viewType };
    if (replace) {
        window.history.replaceState(state, '', path);
    } else {
        window.history.pushState(state, '', path);
    }
}

function syncLoginRoute() {
    if (!supportsAdminCleanRoutes() || window.location.pathname === '/login') return;
    window.history.replaceState({}, '', '/login');
}

function removeCredentialsFromUrl() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('password')) return;

    params.delete('email');
    params.delete('password');
    params.delete('rememberEmail');
    const query = params.toString();
    const path = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    window.history.replaceState(window.history.state, '', path);
}

removeCredentialsFromUrl();

async function verifySavedSession() {
    const token = localStorage.getItem('authToken');
    const rawUser = localStorage.getItem('currentUser');

    if (!token || !rawUser) {
        sessionReady = false;
        authToken = null;
        currentUser = null;
        showLoginView();
        return;
    }

    let cachedUser;
    try {
        cachedUser = JSON.parse(rawUser);
        if (!cachedUser || typeof cachedUser !== 'object' || Array.isArray(cachedUser)) {
            throw new Error('Stored user data is invalid.');
        }
    } catch (error) {
        localStorage.removeItem('authToken');
        localStorage.removeItem('currentUser');
        sessionReady = false;
        authToken = null;
        currentUser = null;
        showLoginView();
        return;
    }

    const tokenPayload = decodeJwtPayload(token);
    if (!tokenPayload || (tokenPayload.exp && tokenPayload.exp * 1000 <= Date.now())) {
        localStorage.removeItem('authToken');
        localStorage.removeItem('currentUser');
        sessionReady = false;
        authToken = null;
        currentUser = null;
        showLoginView();
        return;
    }

    authToken = token;
    currentUser = cachedUser;
    sessionReady = false;
    const cachedDashboardRestored = restoreCachedAdminSession(cachedUser);
    if (!cachedDashboardRestored) showSessionCheckView();

    let verification;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        verification = await requestWithFallback('/users/me', {
            headers: getAuthHeaders()
        });

        if (verification.response.ok || [401, 403].includes(verification.response.status)) {
            break;
        }
        if (attempt === 0) {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
    }

    if (localStorage.getItem('authToken') !== token) return;

    const { response, data, parseError } = verification;
    if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
            localStorage.removeItem('authToken');
            localStorage.removeItem('currentUser');
            authToken = null;
            currentUser = null;
            showLoginView();
            return;
        }

        console.warn('Saved account session could not be verified.', parseError || data.error || response.status);
        if (cachedDashboardRestored) {
            showSessionRestoreNoticeOnce();
            return;
        }
        showSessionCheckError();
        return;
    }

    if (!data.user || typeof data.user.role !== 'string') {
        console.error('Account session verification returned an invalid user.');
        if (cachedDashboardRestored) {
            showSessionRestoreNoticeOnce();
            return;
        }
        showSessionCheckError();
        return;
    }

    currentUser = data.user;
    sessionReady = true;
    sessionStorage.removeItem(SESSION_RESTORE_NOTICE_KEY);
    try {
        localStorage.setItem('currentUser', JSON.stringify(currentUser));
    } catch (error) {
        console.warn('Unable to refresh the locally stored account profile.', error);
    }

    if (currentUser.role !== 'admin') {
        const dashboardPath = getDashboardPath(currentUser.role);
        if (dashboardPath) {
            window.location.replace(dashboardPath);
            return;
        }
        showLoginView();
        showLoginError('This account role cannot access dashboards.');
        return;
    }

    if (!cachedDashboardRestored) {
        showDashboardView();
        initializeDashboard();
        restoreAdminView();
    }
    updateUserDisplay();
}

function restoreCachedAdminSession(cachedUser) {
    if (cachedUser.role !== 'admin') return false;

    currentUser = cachedUser;
    sessionReady = true;
    showDashboardView();
    initializeDashboard();
    restoreAdminView();
    updateUserDisplay();
    return true;
}

function showSessionRestoreNoticeOnce() {
    if (sessionStorage.getItem(SESSION_RESTORE_NOTICE_KEY) === 'true') return;
    sessionStorage.setItem(SESSION_RESTORE_NOTICE_KEY, 'true');
    showNotificationToast('Restored the saved dashboard. Live session verification is temporarily unavailable.', 'warning');
}

document.addEventListener('DOMContentLoaded', verifySavedSession);

window.addEventListener('popstate', () => {
    if (!supportsAdminCleanRoutes() || !sessionReady || !currentUser) return;
    activateAdminView(getAdminViewFromPath() || 'dashboard', true);
});

document.getElementById('sessionRetryButton')?.addEventListener('click', verifySavedSession);
document.getElementById('sessionSignInButton')?.addEventListener('click', showLoginView);
document.getElementById('loginForm')?.addEventListener('submit', handleLogin);

function showLoginError(message) {
    const errorDiv = document.getElementById('loginError');
    if (!errorDiv) return;
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
}

function getNavItemByIcon(iconClass) {
    const navItems = document.querySelectorAll('.nav-item');
    return Array.from(navItems).find(item => item.querySelector(`i.${iconClass}`));
}

function showLoginView() {
    document.documentElement.classList.remove('session-bootstrap');
    sessionReady = false;
    syncLoginRoute();
    document.getElementById('loginView').style.display = 'flex';
    document.getElementById('dashboardContainer').style.display = 'none';
    const sessionCheckView = document.getElementById('sessionCheckView');
    if (sessionCheckView) sessionCheckView.hidden = true;
    showLoginPanel();
    
    const loginForm = document.getElementById('loginForm');
    if (loginForm) {
        loginForm.removeEventListener('submit', handleLogin);
        loginForm.addEventListener('submit', handleLogin);
    }

    const togglePassword = document.getElementById('togglePassword');
    const passwordField = document.getElementById('loginPassword');
    const emailField = document.getElementById('loginEmail');
    const rememberEmailCheckbox = document.getElementById('rememberLoginEmail');
    const errorDiv = document.getElementById('loginError');
    const rememberedEmail = localStorage.getItem('rememberedLoginEmail');
    if (rememberEmailCheckbox) {
        rememberEmailCheckbox.checked = Boolean(rememberedEmail);
        if (rememberedEmail && emailField) emailField.value = rememberedEmail;
        if (!rememberEmailCheckbox.dataset.interactionBound) {
            rememberEmailCheckbox.addEventListener('change', () => {
                if (!rememberEmailCheckbox.checked) {
                    localStorage.removeItem('rememberedLoginEmail');
                }
            });
            rememberEmailCheckbox.dataset.interactionBound = 'true';
        }
    }

    if (togglePassword && passwordField && !togglePassword.dataset.interactionBound) {
        togglePassword.addEventListener('click', () => {
            const isPassword = passwordField.type === 'password';
            passwordField.type = isPassword ? 'text' : 'password';
            togglePassword.setAttribute('aria-pressed', String(isPassword));
            togglePassword.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
            togglePassword.querySelector('i')?.classList.toggle('fa-eye', !isPassword);
            togglePassword.querySelector('i')?.classList.toggle('fa-eye-slash', isPassword);
        });
        togglePassword.dataset.interactionBound = 'true';
    }

    const clearLoginError = () => {
        if (errorDiv && errorDiv.style.display === 'block') {
            errorDiv.style.display = 'none';
            emailField?.removeAttribute('aria-invalid');
            passwordField?.removeAttribute('aria-invalid');
        }
    };

    if (loginForm && !loginForm.dataset.errorClearBound) {
        passwordField?.addEventListener('input', clearLoginError);
        emailField.addEventListener('input', clearLoginError);
        loginForm.dataset.errorClearBound = 'true';
    }

    const forgotButton = document.getElementById('showForgotPassword');
    const forgotForm = document.getElementById('forgotPasswordForm');
    const verifyForm = document.getElementById('verifyRecoveryForm');
    const createPasswordForm = document.getElementById('createPasswordForm');
    const requestAnotherCodeButton = document.getElementById('requestAnotherRecoveryCode');
    if (forgotButton && !forgotButton.dataset.recoveryBound) {
        forgotButton.addEventListener('click', () => {
            const loginEmail = emailField.value.trim();
            const recoveryEmail = document.getElementById('recoveryEmail');
            clearRecoveryCodeTimer();
            recoveryEmailInMemory = null;
            passwordResetTokenInMemory = null;
            recoveryEmail.value = loginEmail;
            setRecoveryMessage('recoveryRequestMessage', '');
            showLoginPanel('forgotPasswordPanel');
            recoveryEmail.focus();
        });
        document.querySelectorAll('[data-login-back]').forEach(button => {
            button.addEventListener('click', () => {
                const recoveryEmail = document.getElementById('recoveryEmail').value.trim();
                if (recoveryEmail) emailField.value = recoveryEmail;
                clearRecoveryCodeTimer();
                recoveryEmailInMemory = null;
                passwordResetTokenInMemory = null;
                showLoginPanel();
            });
        });
        forgotForm?.addEventListener('submit', handleForgotPassword);
        verifyForm?.addEventListener('submit', handleVerifyRecoveryCode);
        createPasswordForm?.addEventListener('submit', handleResetPassword);
        requestAnotherCodeButton?.addEventListener('click', () => {
            handleRecoveryCodeResend(requestAnotherCodeButton);
        });
        forgotButton.dataset.recoveryBound = 'true';
    }
}

function showSessionCheckView() {
    document.documentElement.classList.remove('session-bootstrap');
    document.getElementById('loginView').style.display = 'flex';
    document.getElementById('dashboardContainer').style.display = 'none';
    showLoginPanel();
    const loginPanel = document.getElementById('loginPanel');
    if (loginPanel) loginPanel.hidden = true;
    const sessionCheckView = document.getElementById('sessionCheckView');
    if (sessionCheckView) sessionCheckView.hidden = false;
    const message = document.getElementById('sessionCheckMessage');
    if (message) message.textContent = 'Checking your saved session...';
    const icon = document.getElementById('sessionCheckIcon');
    if (icon) icon.className = 'fa-solid fa-spinner fa-spin';
    const retryButton = document.getElementById('sessionRetryButton');
    if (retryButton) retryButton.hidden = true;
    const signInButton = document.getElementById('sessionSignInButton');
    if (signInButton) signInButton.hidden = true;
}

function showSessionCheckError() {
    const message = document.getElementById('sessionCheckMessage');
    if (message) message.textContent = 'We could not verify your session right now. Your saved sign-in is still on this device. Please try again.';
    const icon = document.getElementById('sessionCheckIcon');
    if (icon) icon.className = 'fa-solid fa-circle-exclamation';
    const retryButton = document.getElementById('sessionRetryButton');
    if (retryButton) retryButton.hidden = false;
    const signInButton = document.getElementById('sessionSignInButton');
    if (signInButton) signInButton.hidden = false;
}

function showLoginPanel(panelId = 'loginPanel') {
    ['loginPanel', 'forgotPasswordPanel', 'verifyRecoveryPanel', 'createPasswordPanel'].forEach(id => {
        const panel = document.getElementById(id);
        if (panel) panel.hidden = id !== panelId;
    });

    if (panelId === 'loginPanel') {
        document.getElementById('createPasswordForm').hidden = false;
        document.querySelector('#createPasswordPanel .login-heading h1').textContent = 'Create new password';
        document.querySelector('#createPasswordPanel .login-heading p').textContent = 'Enter a new secure password for your account.';
        const successMessage = document.getElementById('passwordResetSuccessMessage');
        successMessage.hidden = true;
        successMessage.textContent = '';
        document.getElementById('loginEmail').value = recoveryEmailInMemory || document.getElementById('loginEmail').value;
        document.getElementById('loginPassword').value = '';
        document.getElementById('loginPassword').removeAttribute('aria-invalid');
        document.getElementById('loginError').style.display = 'none';
    }
}

function clearRecoveryCodeTimer() {
    if (recoveryCodeTimer) {
        clearInterval(recoveryCodeTimer);
        recoveryCodeTimer = null;
    }
    recoveryCodeExpiresAt = null;
}

function startRecoveryCodeTimer() {
    clearRecoveryCodeTimer();
    recoveryCodeExpiresAt = Date.now() + 15 * 60 * 1000;
    const hint = document.getElementById('recoveryCodeHint');
    const verifyButton = document.querySelector('#verifyRecoveryForm .login-submit');

    const updateCountdown = () => {
        const remainingSeconds = Math.max(0, Math.ceil((recoveryCodeExpiresAt - Date.now()) / 1000));
        const minutes = Math.floor(remainingSeconds / 60);
        const seconds = String(remainingSeconds % 60).padStart(2, '0');
        hint.textContent = remainingSeconds > 0
            ? `Expires in ${minutes}:${seconds}`
            : 'Code expired. Resend a new code to continue.';
        verifyButton.disabled = remainingSeconds === 0;
        if (remainingSeconds === 0) clearRecoveryCodeTimer();
    };

    updateCountdown();
    recoveryCodeTimer = setInterval(updateCountdown, 1000);
}

function setRecoveryMessage(elementId, message, type = 'info') {
    const element = document.getElementById(elementId);
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('is-error', type === 'error');
    element.classList.toggle('is-success', type === 'success');
    element.hidden = !message;
}

async function requestRecoveryCode(email, submitButton, messageId) {
    const originalLabel = submitButton?.querySelector('span')?.textContent;
    if (submitButton) {
        submitButton.disabled = true;
        submitButton.setAttribute('aria-busy', 'true');
        if (submitButton.querySelector('span')) submitButton.querySelector('span').textContent = 'Sending code...';
    }
    setRecoveryMessage(messageId, '');

    try {
        const { response, data, parseError } = await requestWithFallback('/users/forgot-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });
        if (parseError) throw parseError;
        if (!response.ok) {
            setRecoveryMessage(messageId, data.error || 'Unable to send a recovery code. Please try again.', 'error');
            return false;
        }

        recoveryEmailInMemory = email;
        passwordResetTokenInMemory = null;
        document.getElementById('recoveryEmailDisplay').textContent = email;
        document.getElementById('verifyRecoveryForm').reset();
        setRecoveryMessage('recoveryVerifyMessage', '');
        setRecoveryMessage('passwordResetMessage', '');
        document.getElementById('passwordResetSuccessMessage').hidden = true;
        document.getElementById('passwordResetSuccessMessage').textContent = '';
        startRecoveryCodeTimer();
        showLoginPanel('verifyRecoveryPanel');
        document.getElementById('recoveryCode').focus();
        return true;
    } catch (error) {
        console.error('Password recovery request error:', error);
        setRecoveryMessage(messageId, 'Unable to reach the password recovery service. Please try again.', 'error');
        return false;
    } finally {
        if (submitButton) {
            submitButton.disabled = false;
            submitButton.removeAttribute('aria-busy');
            if (submitButton.querySelector('span')) submitButton.querySelector('span').textContent = originalLabel;
        }
    }
}

async function handleForgotPassword(event) {
    event.preventDefault();
    const email = document.getElementById('recoveryEmail').value.trim();
    await requestRecoveryCode(email, event.currentTarget.querySelector('.login-submit'), 'recoveryRequestMessage');
}

async function handleRecoveryCodeResend(button) {
    const email = recoveryEmailInMemory || document.getElementById('recoveryEmail').value.trim();
    const sent = await requestRecoveryCode(email, button, 'recoveryVerifyMessage');
    if (sent) setRecoveryMessage('recoveryVerifyMessage', 'If an account exists, a new recovery code was sent. Check your inbox.', 'success');
}

async function handleVerifyRecoveryCode(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = document.getElementById('recoveryCode').value.trim();
    const button = form.querySelector('.login-submit');
    setRecoveryMessage('recoveryVerifyMessage', '');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.querySelector('span').textContent = 'Verifying code...';

    try {
        const { response, data, parseError } = await requestWithFallback('/users/verify-recovery-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: recoveryEmailInMemory, code })
        });
        if (parseError) throw parseError;
        if (!response.ok) {
            setRecoveryMessage('recoveryVerifyMessage', data.error || 'The recovery code is invalid or expired.', 'error');
            return;
        }

        passwordResetTokenInMemory = data.resetToken;
        clearRecoveryCodeTimer();
        showLoginPanel('createPasswordPanel');
        document.getElementById('newPassword').focus();
    } catch (error) {
        console.error('Recovery code verification error:', error);
        setRecoveryMessage('recoveryVerifyMessage', 'Unable to verify the recovery code right now. Please try again.', 'error');
    } finally {
        button.disabled = !document.getElementById('verifyRecoveryPanel').hidden
            && (!recoveryCodeExpiresAt || recoveryCodeExpiresAt <= Date.now());
        button.removeAttribute('aria-busy');
        button.querySelector('span').textContent = 'Verify code';
    }
}

async function handleResetPassword(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = document.getElementById('newPassword').value;
    const confirmation = document.getElementById('confirmNewPassword').value;
    const button = form.querySelector('.login-submit');
    const messageId = 'passwordResetMessage';
    setRecoveryMessage(messageId, '');

    if (password !== confirmation) {
        setRecoveryMessage(messageId, 'The passwords do not match. Please check and try again.', 'error');
        document.getElementById('confirmNewPassword').focus();
        return;
    }

    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.querySelector('span').textContent = 'Resetting password...';
    try {
        const { response, data, parseError } = await requestWithFallback('/users/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: recoveryEmailInMemory, resetToken: passwordResetTokenInMemory, password })
        });
        if (parseError) throw parseError;
        if (!response.ok) {
            setRecoveryMessage(messageId, data.error || 'Unable to reset your password. Please try again.', 'error');
            return;
        }

        form.hidden = true;
        document.querySelector('#createPasswordPanel .login-heading h1').textContent = 'Password updated';
        document.querySelector('#createPasswordPanel .login-heading p').textContent = 'Your password has been reset. You can now sign in with your new password.';
        setRecoveryMessage(messageId, '');
        const successMessage = document.getElementById('passwordResetSuccessMessage');
        successMessage.textContent = data.message || 'Password reset successfully. You can now sign in.';
        successMessage.hidden = false;
        document.getElementById('loginEmail').value = recoveryEmailInMemory;
        passwordResetTokenInMemory = null;
    } catch (error) {
        console.error('Password reset error:', error);
        setRecoveryMessage(messageId, 'Unable to reach the password recovery service. Please try again.', 'error');
    } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.querySelector('span').textContent = 'Reset password';
    }
}

function showDashboardView() {
    document.documentElement.classList.remove('session-bootstrap');
    document.getElementById('loginView').style.display = 'none';
    document.getElementById('dashboardContainer').style.display = 'flex';
}

function restoreAdminView() {
    let viewType = getAdminViewFromPath() || localStorage.getItem('adminActiveView') || 'dashboard';
    if (!ADMIN_VIEW_PATHS[viewType]) {
        viewType = ADMIN_VIEW_FALLBACKS[viewType] || 'dashboard';
    }
    activateAdminView(viewType, true);
}

function activateAdminView(viewType, replaceRoute = false) {
    if (viewType === 'financeManagement' && currentUser?.role === 'admin') {
        showView('financeManagement', { replaceRoute });
        loadAffiliatePayoutRequests();
    } else if (viewType === 'userManagement') {
        const savedRole = localStorage.getItem('adminActiveUserRole') || localStorage.getItem('adminActiveTeamRole');
        const roleFilter = document.getElementById('usersRoleFilter');
        if (roleFilter) roleFilter.value = ['admin', 'affiliate', 'customer', 'driver'].includes(savedRole) ? savedRole : '';
        showView('userManagement', { replaceRoute });
        loadUsers();
    } else if (viewType === 'vehicleManagement' && ['admin', 'affiliate'].includes(currentUser?.role)) {
        showView('vehicleManagement', { replaceRoute });
        loadVehicles();
    } else if (viewType === 'vehicleApproval' && ['admin', 'affiliate'].includes(currentUser?.role)) {
        showView('vehicleApproval', { replaceRoute });
        loadVehicleApprovalRequests();
    } else if (viewType === 'ratesManagement') {
        showView('ratesManagement', { replaceRoute });
        loadRates();
    } else if (viewType === 'operationalReports' && currentUser?.role === 'admin') {
        showView('operationalReports', { replaceRoute });
        loadOperationalReports();
    } else if (viewType === 'activityLog' && currentUser?.role === 'admin') {
        showView('activityLog', { replaceRoute });
        loadActivityLog();
    } else if (viewType === 'accountSettings') {
        showView('accountSettings', { replaceRoute });
    } else {
        showView('dashboard', { replaceRoute });
    }
}

async function handleLogin(e) {
    e.preventDefault();
    
    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    const errorDiv = document.getElementById('loginError');
    const emailField = document.getElementById('loginEmail');
    const passwordField = document.getElementById('loginPassword');
    const submitButton = document.querySelector('#loginForm .login-submit');
    const submitIcon = submitButton.querySelector('i');

    if (!email || !password) {
        const message = 'Email and password required';
        errorDiv.textContent = message;
        errorDiv.style.display = 'block';
        if (!email) emailField.setAttribute('aria-invalid', 'true');
        if (!password) passwordField.setAttribute('aria-invalid', 'true');
        return;
    }
    
    submitButton.disabled = true;
    submitButton.setAttribute('aria-busy', 'true');
    submitButton.querySelector('span').textContent = 'Signing in...';
    submitIcon.classList.remove('fa-arrow-right');
    submitIcon.classList.add('fa-spinner', 'fa-spin');
    try {
        const { response, data, parseError } = await requestWithFallback('/users/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });

        if (parseError) {
            throw parseError;
        }
        
        if (!response.ok) {
            const message = data.error || 'Login failed';
            errorDiv.textContent = message;
            errorDiv.style.display = 'block';
            emailField.setAttribute('aria-invalid', 'true');
            passwordField.setAttribute('aria-invalid', 'true');
            showNotificationToast(message, 'error');
            return;
        }
        
        const dashboardPath = getDashboardPath(data.user?.role);
        if (!dashboardPath) {
            showLoginError('This account role cannot access dashboards.');
            return;
        }

        localStorage.setItem('authToken', data.token);
        localStorage.setItem('currentUser', JSON.stringify(data.user));
        if (document.getElementById('rememberLoginEmail')?.checked) {
            localStorage.setItem('rememberedLoginEmail', email);
        } else {
            localStorage.removeItem('rememberedLoginEmail');
        }
        currentUser = data.user;
        authToken = data.token;
        sessionReady = true;
        sessionStorage.removeItem(SESSION_RESTORE_NOTICE_KEY);

        if (currentUser.role !== 'admin') {
            window.location.replace(dashboardPath);
            return;
        }

        localStorage.setItem('adminActiveView', 'dashboard');
        updateUserDisplay();
        showDashboardView();
        showView('dashboard');
        showUserManagementIfAdmin();
        initializeDashboard();
        showNotificationToast('Login successful!', 'success');
        return;
    } catch (error) {
        console.error("Login error:", error);
        const isLocalHost = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
        const message = isLocalHost
            ? 'Network error. Start backend: cd backend && npm start'
            : 'Network error. Please try again.';
        errorDiv.textContent = message;
        errorDiv.style.display = 'block';
        emailField.setAttribute('aria-invalid', 'true');
        passwordField.setAttribute('aria-invalid', 'true');
        showNotificationToast(message, 'error');
    } finally {
        submitButton.disabled = false;
        submitButton.removeAttribute('aria-busy');
        submitButton.querySelector('span').textContent = 'Sign in';
        submitIcon.classList.remove('fa-spinner', 'fa-spin');
        submitIcon.classList.add('fa-arrow-right');
    }
}

function resolveApiBaseCandidates() {
    const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    if (isLocalHost) {
        // In local development, force direct backend targets to avoid hitting production credentials/data.
        return ['http://127.0.0.1:3000/api', 'http://localhost:3000/api', '/api'];
    }

    // In deployed environments, use same-origin rewrite first, then production direct fallback.
    return ['/api', 'https://api.mayonrentacar.com.ph/api'];
}

async function requestWithFallback(path, options = {}) {
    let lastError = null;
    let lastResponse = null;
    let lastData = null;
    let lastBase = null;

    for (const base of API_BASE_CANDIDATES) {
        try {
            const response = await fetch(`${base}${path}`, options);
            const contentType = response.headers.get('content-type') || '';

            if (!contentType.includes('application/json')) {
                const responseText = await response.text();
                throw new Error(`Unexpected response from ${base}${path}: ${responseText.slice(0, 120)}`);
            }

            const data = await response.json();

            // If endpoint exists and validated credentials fail, return immediately.
            if (!response.ok) {
                if (response.status === 404) {
                    continue;
                }
                if (response.status === 429 || response.status >= 500) {
                    lastError = new Error(`Temporary server error from ${base}${path}: ${response.status}`);
                    lastResponse = response;
                    lastData = data;
                    lastBase = base;
                    continue;
                }
                return { response, data, base };
            }

            if (response.ok) {
                if (API_URL !== base) {
                    API_URL = base;
                }
                return { response, data, base };
            }
        } catch (error) {
            lastError = error;
            if (DEBUG) {
                console.warn(`[AUTH] failed request via ${base}${path}:`, error.message);
            }
        }
    }

    if (lastResponse) {
        return { response: lastResponse, data: lastData, base: lastBase };
    }

    return {
        response: { ok: false, status: 503 },
        data: { error: 'Login service is currently unavailable. Please try again in a moment.' },
        parseError: lastError
    };
}

async function requestJson(path, options = {}) {
    let lastError = null;

    for (const base of API_BASE_CANDIDATES) {
        try {
            const response = await fetch(`${base}${path}`, options);
            const contentType = response.headers.get('content-type') || '';

            if (!contentType.includes('application/json')) {
                const responseText = await response.text();
                throw new Error(`Unexpected response from ${base}${path}: ${responseText.slice(0, 120)}`);
            }

            const data = await response.json();

            if (API_URL !== base) {
                API_URL = base;
            }

            return { response, data, base };
        } catch (error) {
            lastError = error;
            if (DEBUG) {
                console.warn(`[API] request failed via ${base}${path}:`, error.message);
            }
        }
    }

    throw lastError || new Error(`Request failed for ${path}`);
}

function toggleAccountMenu() {
    const dropdown = document.getElementById('accountDropdown');
    const userProfile = document.querySelector('.sidebar .user-profile');
    if (!dropdown || !userProfile) return;

    const sidebar = document.getElementById('sidebar');
    const wasCollapsed = window.innerWidth >= 768 && sidebar?.classList.contains('collapsed');
    if (wasCollapsed) {
        sidebar.classList.remove('collapsed');
        const toggleButton = document.getElementById('toggleBtn');
        toggleButton?.setAttribute('aria-expanded', 'true');
        toggleButton?.setAttribute('aria-label', 'Collapse navigation');
    }

    const isOpen = wasCollapsed || !dropdown.classList.contains('active');
    dropdown.classList.toggle('active', isOpen);
    userProfile.setAttribute('aria-expanded', String(isOpen));
    userProfile.setAttribute('aria-label', isOpen ? 'Close profile menu' : 'Open profile menu');
}

function logout() {
    if (confirm('Are you sure you want to logout?')) {
        localStorage.removeItem('authToken');
        localStorage.removeItem('currentUser');
        localStorage.removeItem('adminActiveView');
        currentUser = null;
        authToken = null;
        sessionReady = false;
        showLoginView();
    }
}

function updateUserDisplay() {
    if (currentUser) {
        const initials = (currentUser.fullname || 'U').substring(0, 1).toUpperCase();
        document.getElementById('userAvatar').textContent = initials;
        document.getElementById('userFullname').textContent = currentUser.fullname || currentUser.username;
        const roleLabels = { admin: 'Administrator', affiliate: 'Affiliate', customer: 'Customer', driver: 'Driver' };
        document.getElementById('userRoleDisplay').textContent = roleLabels[currentUser.role] || 'User';
    }
}



function showUserManagementIfAdmin() {
    const usersNavItem = getNavItemByIcon('fa-users');
    const fleetNavItem = document.getElementById('fleetNavItem');
    const reportsNavItem = getNavItemByIcon('fa-chart-column');
    const activityNavItem = getNavItemByIcon('fa-clock-rotate-left');
    const isAdmin = currentUser?.role === 'admin';
    const hasFleetAccess = isAdmin || currentUser?.role === 'affiliate';
    if (isAdmin) {
        if (usersNavItem) usersNavItem.style.display = 'block';
        if (reportsNavItem) reportsNavItem.style.display = 'block';
        if (activityNavItem) activityNavItem.style.display = 'block';
        setupUserManagementNavigation();
    } else {
        if (usersNavItem) usersNavItem.style.display = 'none';
        if (reportsNavItem) reportsNavItem.style.display = 'none';
        if (activityNavItem) activityNavItem.style.display = 'none';
    }
    if (fleetNavItem) fleetNavItem.hidden = !hasFleetAccess;
    if (hasFleetAccess) setupFleetNavigation();
}

function setupUserManagementNavigation() {
    const dashboardNavItem = getNavItemByIcon('fa-calendar-check');
    
    if (dashboardNavItem) {
        dashboardNavItem.onclick = (e) => {
            e.preventDefault();
            showView('dashboard');
        };
    }
}

function setupFleetNavigation() {
    const fleetNavItem = document.getElementById('fleetNavItem');
    if (fleetNavItem) {
        fleetNavItem.onclick = toggleFleetSubmenu;
    }
}

function decodeJwtPayload(token) {
    if (typeof token !== 'string') return null;

    const parts = token.split('.');
    if (parts.length < 2) return null;

    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padding = (4 - (base64.length % 4)) % 4;
    if (padding) base64 += '='.repeat(padding);

    try {
        const normalized = typeof atob === 'function'
            ? atob(base64)
            : Buffer.from(base64, 'base64').toString('binary');
        const decoded = decodeURIComponent(
            normalized.split('').map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')
        );
        return JSON.parse(decoded);
    } catch (e) {
        return null;
    }
}

function getAuthHeaders() {
    const token = localStorage.getItem('authToken') || authToken || '';
    const headers = { 'Content-Type': 'application/json' };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

// For multipart/form-data requests — let the browser set its own Content-Type (with boundary).
function getAuthHeadersForUpload() {
    const token = localStorage.getItem('authToken') || authToken || '';
    const headers = {};
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

function ensureAuth() {
    const token = localStorage.getItem('authToken') || authToken || '';
    if (!token) {
        showNotificationToast('Missing authentication. Please login again.', 'error');
        showLoginView();
        setTimeout(() => document.getElementById('loginEmail')?.focus(), 120);
        return false;
    }
    try {
        const payload = decodeJwtPayload(token);
        if (!payload) {
            throw new Error('Unable to decode token');
        }
        if (payload.exp && payload.exp * 1000 < Date.now()) {
            showNotificationToast('Session expired. Please login again.', 'warning');
            showLoginView();
            setTimeout(() => document.getElementById('loginEmail')?.focus(), 120);
            return false;
        }
    } catch (e) {
        showNotificationToast('Invalid auth token. Please login again.', 'error');
        showLoginView();
        setTimeout(() => document.getElementById('loginEmail')?.focus(), 120);
        return false;
    }
    return true;
}

let API_URL = API_BASE_CANDIDATES[0];
let activeStatus = 'open';
let currentBookingsList = [];
let currentFilteredList = []; // Track filtered results for pagination
let currentPage = 1;
let bookingDetailsReturnScrollY = 0;
let bookingDetailsReturnButton = null;
let bookingDetailsInitialState = null;
const ITEMS_PER_PAGE = 10;
const BOOKING_STATUS_OPTIONS = [
    { id: 'all', label: 'All' },
    { id: 'open', label: 'Open' },
    { id: 'quoted', label: 'Quoted' },
    { id: 'approved', label: 'Customer Approved' },
    { id: 'assignment', label: 'For Assignment' },
    { id: 'pending', label: 'Pending Payment' },
    { id: 'confirmed', label: 'Confirmed' },
    { id: 'ongoing', label: 'Ongoing' },
    { id: 'completed', label: 'Completed' },
    { id: 'deposited', label: 'Deposited' },
    { id: 'cancelled', label: 'Cancelled' },
    { id: 'no-avail', label: 'Cancelled - No Availability' },
    { id: 'lost', label: 'Cancelled - Lost' }
];

function persistBookingStatus(statusId) {
    activeStatus = statusId || 'open';
    try {
        localStorage.setItem('adminBookingStatus', activeStatus);
    } catch (error) {
        console.warn('Unable to persist booking status:', error);
    }
    return activeStatus;
}

function getBookingFilterState() {
    return {
        searchQuery: (document.getElementById('searchBar')?.value || '').toLowerCase().trim(),
        serviceQuery: document.getElementById('filterService')?.value || '',
        typeQuery: document.getElementById('filterType')?.value || '',
        areaQuery: document.getElementById('filterArea')?.value || '',
        startDateQuery: document.getElementById('filterStartDate')?.value || '',
        endDateQuery: document.getElementById('filterEndDate')?.value || ''
    };
}

function bookingMatchesFilters(booking, filters) {
    const { searchQuery, serviceQuery, typeQuery, areaQuery, startDateQuery, endDateQuery } = filters;
    const matchSearch =
        (booking.ref || '').toLowerCase().includes(searchQuery) ||
        (booking.name || '').toLowerCase().includes(searchQuery) ||
        (booking.email || '').toLowerCase().includes(searchQuery) ||
        (booking.vehicleType || '').toLowerCase().includes(searchQuery);

    const matchService = !serviceQuery || booking.serviceOption === serviceQuery;
    const bookingRentalType = (booking.rentalType || '').toLowerCase().replace(/\s+/g, '-');
    const matchType = !typeQuery || bookingRentalType === typeQuery;
    const bookingArea = (booking.area || '').toLowerCase().trim();
    const selectedArea = areaQuery.toLowerCase().trim();
    const matchArea = !areaQuery || bookingArea === selectedArea;

    const bookingStartDate = String(booking.pickup_date || '').slice(0, 10);
    const rawBookingEndDate = String(booking.return_date || '');
    const bookingEndDate = rawBookingEndDate && rawBookingEndDate !== '—'
        ? rawBookingEndDate.slice(0, 10)
        : bookingStartDate;
    const matchStartDate = !startDateQuery || Boolean(bookingEndDate && bookingEndDate >= startDateQuery);
    const matchEndDate = !endDateQuery || Boolean(bookingStartDate && bookingStartDate <= endDateQuery);

    return matchSearch && matchService && matchType && matchArea && matchStartDate && matchEndDate;
}

function applyBookingFilters(bookingsList = currentBookingsList) {
    const filters = getBookingFilterState();
    const filtersActive = Object.values(filters).some(Boolean);

    if (!filtersActive) {
        currentFilteredList = [];
        renderTable(bookingsList, currentPage);
        return;
    }

    const filteredList = (bookingsList || []).filter(booking => bookingMatchesFilters(booking, filters));

    currentFilteredList = filteredList;
    renderTableFiltered(filteredList);
}

function getActiveBookingStatusLabel() {
    const activePill = Array.from(document.querySelectorAll('#statusPills .pill'))
        .find(pill => pill.dataset.status === activeStatus);
    return activePill?.querySelector('.pill-label')?.textContent.trim()
        || activeStatus.replace(/-/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
}

function updateBookingResultsSummary(totalCount, filtersActive) {
    const summary = document.getElementById('bookingResultsSummary');
    const clearFiltersButton = document.getElementById('clearBookingFiltersBtn');
    if (!summary || !clearFiltersButton) return;

    const statusLabel = getActiveBookingStatusLabel().toLowerCase();
    const start = totalCount ? (currentPage - 1) * ITEMS_PER_PAGE + 1 : 0;
    const end = Math.min(currentPage * ITEMS_PER_PAGE, totalCount);
    const bookingNoun = totalCount === 1 ? 'booking' : 'bookings';

    if (filtersActive) {
        summary.textContent = totalCount
            ? `Showing ${start}–${end} of ${totalCount} matching ${statusLabel} ${bookingNoun} (${currentBookingsList.length} total)`
            : `0 matching ${statusLabel} bookings (${currentBookingsList.length} total)`;
    } else {
        summary.textContent = totalCount
            ? `Showing ${start}–${end} of ${totalCount} ${statusLabel} ${bookingNoun}`
            : `0 ${statusLabel} bookings`;
    }

    clearFiltersButton.hidden = !filtersActive;
}

function renderBookingEmptyState(filtersActive) {
    const tableBody = document.getElementById('tableBody');
    if (!tableBody) return;

    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 7;
    cell.className = 'no-data';

    const emptyState = document.createElement('div');
    emptyState.className = 'booking-empty-state';
    const title = document.createElement('strong');
    const description = document.createElement('span');

    if (filtersActive) {
        title.textContent = 'No bookings match these filters';
        description.textContent = 'Try changing your search or filters, or clear them to see all bookings in this status.';
    } else {
        title.textContent = `No ${getActiveBookingStatusLabel().toLowerCase()} bookings`;
        description.textContent = 'Bookings in this status will appear here.';
    }

    emptyState.append(title, description);
    cell.appendChild(emptyState);
    row.appendChild(cell);
    tableBody.replaceChildren(row);
}

function clearBookingFilters() {
    const searchBar = document.getElementById('searchBar');
    const serviceFilter = document.getElementById('filterService');
    const typeFilter = document.getElementById('filterType');
    const areaFilter = document.getElementById('filterArea');
    const startDateFilter = document.getElementById('filterStartDate');
    const endDateFilter = document.getElementById('filterEndDate');
    const moreFiltersButton = document.getElementById('moreFiltersBtn');
    const advancedFilters = document.getElementById('advancedFilters');

    if (searchBar) searchBar.value = '';
    [serviceFilter, typeFilter, areaFilter].forEach(select => {
        if (!select) return;
        select.value = '';
        const popover = select.closest('.filter-popover');
        const trigger = popover?.querySelector('.filter-popover-trigger');
        if (trigger) {
            trigger.textContent = popover.dataset.label;
            trigger.setAttribute('aria-expanded', 'false');
        }
        popover?.classList.remove('is-open');
        popover?.querySelectorAll('[role="option"]').forEach(option => {
            option.setAttribute('aria-selected', String(option.textContent.trim() === select.selectedOptions[0]?.textContent.trim()));
        });
    });
    if (startDateFilter) startDateFilter.value = '';
    if (endDateFilter) endDateFilter.value = '';
    if (startDateFilter) startDateFilter.max = '';
    if (endDateFilter) endDateFilter.min = '';
    if (advancedFilters) advancedFilters.hidden = true;
    if (moreFiltersButton) moreFiltersButton.setAttribute('aria-expanded', 'false');

    filterCurrentBookings();
    searchBar?.focus();
}

function initializeFilterPopovers() {
    const selects = ['filterService', 'filterType', 'filterArea']
        .map(id => document.getElementById(id))
        .filter(Boolean);

    const closeFilterPopover = (popover, returnFocus = false) => {
        const trigger = popover.querySelector('.filter-popover-trigger');
        popover.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        if (returnFocus) trigger.focus();
    };

    selects.forEach(select => {
        const popover = select.closest('.filter-popover');
        if (!popover) return;

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'filter-popover-trigger';
        trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.setAttribute('aria-controls', `${select.id}Options`);

        const selectedOption = select.selectedOptions[0];
        select.value = '';
        trigger.textContent = selectedOption?.value === '__placeholder__'
            ? popover.dataset.label
            : selectedOption?.textContent.trim() || popover.dataset.label;

        const menu = document.createElement('div');
        menu.id = `${select.id}Options`;
        menu.className = 'filter-popover-menu';
        menu.setAttribute('role', 'listbox');
        menu.setAttribute('aria-label', popover.dataset.label);

        Array.from(select.options)
            .filter(option => !option.disabled && !option.hidden)
            .forEach(option => {
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'filter-popover-option';
                item.setAttribute('role', 'option');
                item.setAttribute('aria-selected', String(option.value === select.value));
                item.textContent = option.textContent.trim();
                item.addEventListener('click', () => {
                    select.value = option.value;
                    trigger.textContent = option.textContent.trim();
                    menu.querySelectorAll('[role="option"]').forEach(menuOption => {
                        menuOption.setAttribute('aria-selected', String(menuOption === item));
                    });
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    closeFilterPopover(popover);
                    trigger.focus();
                });
                menu.appendChild(item);
            });

        select.classList.add('filter-popover-native-select');
        select.setAttribute('aria-hidden', 'true');
        select.tabIndex = -1;
        popover.insertBefore(trigger, select);
        popover.appendChild(menu);

        trigger.addEventListener('click', () => {
            const willOpen = !popover.classList.contains('is-open');
            document.querySelectorAll('.filter-popover.is-open').forEach(openPopover => {
                closeFilterPopover(openPopover);
            });
            popover.classList.toggle('is-open', willOpen);
            trigger.setAttribute('aria-expanded', String(willOpen));
            if (willOpen) {
                const triggerRect = trigger.getBoundingClientRect();
                const menuRect = menu.getBoundingClientRect();
                const left = Math.max(12, Math.min(triggerRect.left, window.innerWidth - menuRect.width - 12));
                menu.style.left = `${left - popover.getBoundingClientRect().left}px`;
                const selectedItem = menu.querySelector('[aria-selected="true"]') || menu.querySelector('[role="option"]');
                selectedItem?.focus();
            }
        });

        trigger.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (!popover.classList.contains('is-open')) trigger.click();
                menu.querySelector('[aria-selected="true"]')?.focus();
            }
        });

        menu.addEventListener('keydown', event => {
            const items = Array.from(menu.querySelectorAll('[role="option"]'));
            const currentIndex = items.indexOf(document.activeElement);
            if (event.key === 'Escape') {
                event.preventDefault();
                closeFilterPopover(popover, true);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                items[(currentIndex + direction + items.length) % items.length]?.focus();
            }
        });
    });

    document.addEventListener('click', event => {
        document.querySelectorAll('.filter-popover.is-open').forEach(popover => {
            if (!popover.contains(event.target)) closeFilterPopover(popover);
        });

        const moreFiltersDropdown = document.querySelector('.more-filters-dropdown');
        const moreFiltersButton = document.getElementById('moreFiltersBtn');
        const advancedFilters = document.getElementById('advancedFilters');
        if (
            moreFiltersButton?.getAttribute('aria-expanded') === 'true'
            && !moreFiltersDropdown?.contains(event.target)
        ) {
            moreFiltersButton.setAttribute('aria-expanded', 'false');
            if (advancedFilters) advancedFilters.hidden = true;
        }
    });

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;

        const moreFiltersButton = document.getElementById('moreFiltersBtn');
        const advancedFilters = document.getElementById('advancedFilters');
        if (moreFiltersButton?.getAttribute('aria-expanded') === 'true') {
            moreFiltersButton.setAttribute('aria-expanded', 'false');
            if (advancedFilters) advancedFilters.hidden = true;
            moreFiltersButton.focus();
        }
    });
}

// ========================================================
// 1. METRICS ENGINE: KUKUNIN ANG MGA BILANG MULA SA SERVER
// ========================================================
async function fetchStatusCounts() {
    try {
        const response = await fetch(`${API_URL}/status-counts`);
        if (!response.ok) throw new Error('Network response was not ok');
        
        const counts = await response.json();
        
        const statuses = BOOKING_STATUS_OPTIONS.map(status => ({
            ...status,
            count: counts[status.id] || 0
        }));

        renderStatusPills(statuses);
    } catch (error) {
        console.error("Error fetching counts:", error);
    }
}

// ========================================================
// 2. PILLS ENGINE: I-RENDER ANG MGA TABS SA SCREEN
// ========================================================
function renderStatusPills(statuses) {
    const container = document.getElementById('statusPills');
    if (!container) return;
    container.innerHTML = '';

    statuses.forEach(status => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `pill ${status.id === activeStatus ? 'active' : ''}`;
        pill.dataset.status = status.id;
        pill.setAttribute('aria-pressed', String(status.id === activeStatus));
        
        pill.innerHTML = `
            <span class="pill-label">${status.label}</span>
            ${status.count > 0 ? `<span class="count-badge">${status.count}</span>` : ''}
        `;

        pill.addEventListener('click', () => {
            if (activeStatus === status.id) return;
            persistBookingStatus(status.id);
            currentPage = 1;
            
            document.querySelectorAll('#statusPills .pill').forEach(p => {
                p.classList.remove('active');
                p.setAttribute('aria-pressed', 'false');
            });
            pill.classList.add('active');
            pill.setAttribute('aria-pressed', 'true');
            
            fetchBookings();
        });

        container.appendChild(pill);
    });
}

// ========================================================
// 3. DATA FETCH ENGINE: KUKUNIN ANG BOOKINGS BASE SA TAB
// ========================================================
async function fetchBookings() {
    const tableBody = document.getElementById('tableBody');
    const resultsSummary = document.getElementById('bookingResultsSummary');
    const clearFiltersButton = document.getElementById('clearBookingFiltersBtn');
    if (tableBody) {
        tableBody.innerHTML = `<tr><td colspan="7" class="loading-text">Loading bookings...</td></tr>`;
    }
    if (resultsSummary) resultsSummary.textContent = 'Loading bookings...';
    if (clearFiltersButton) clearFiltersButton.hidden = true;

    try {
        const response = await fetch(`${API_URL}/bookings?status=${activeStatus}`, {
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error('Failed to fetch bookings');
        
        const bookings = await response.json();
        currentBookingsList = Array.isArray(bookings) ? bookings : [];
        applyBookingFilters(currentBookingsList);
    } catch (error) {
        console.error("Error fetching bookings:", error);
        if (resultsSummary) resultsSummary.textContent = 'Unable to load bookings. Please try again.';
        if (tableBody) {
            tableBody.innerHTML = `<tr><td colspan="7" class="error-text" style="color: #ff4d4d; text-align: center; padding: 20px;">Server connection lost. Please try again.</td></tr>`;
        }
    }
}

// ========================================================
// 4. GRID TABLE VIEW DISPLAY LAYOUT
// ========================================================
function createBookingTableRow(booking) {
    const displayStatus = booking.status || 'Open';
    const statusClass = `badge-${displayStatus.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const displayRentalType = booking.rentalType === 'with-driver' || booking.rentalType === 'with driver'
        ? 'With Driver'
        : 'Self-Drive';
    const row = document.createElement('tr');
    const columns = [
        ['Ref #', booking.ref || '—'],
        ['Name', booking.name || '—'],
        ['Rental Type', displayRentalType],
        ['Service Option', booking.serviceOption || '—'],
        ['Vehicle Type', booking.vehicleType || '—']
    ];

    columns.forEach(([label, value], index) => {
        const cell = document.createElement('td');
        cell.dataset.label = label;
        if (index === 0 || index === 1) {
            const strong = document.createElement('strong');
            strong.textContent = value;
            cell.appendChild(strong);
        } else {
            cell.textContent = value;
        }
        row.appendChild(cell);
    });

    const statusCell = document.createElement('td');
    statusCell.dataset.label = 'Status';
    const statusBadge = document.createElement('span');
    statusBadge.className = `status-badge ${statusClass}`;
    statusBadge.textContent = displayStatus;
    statusCell.appendChild(statusBadge);
    row.appendChild(statusCell);

    const actionsCell = document.createElement('td');
    actionsCell.dataset.label = 'Actions';
    actionsCell.className = 'booking-row-actions';
    [
        { className: 'btn-view', icon: 'fa-eye', label: 'View booking' },
        { className: 'btn-delete', icon: 'fa-trash', label: 'Delete booking' }
    ].forEach(action => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `btn-action ${action.className}`;
        button.dataset.ref = booking.ref || '';
        button.setAttribute('aria-label', `${action.label}${booking.ref ? ` ${booking.ref}` : ''}`);
        button.title = action.label;
        const icon = document.createElement('i');
        icon.className = `fa-solid ${action.icon}`;
        icon.setAttribute('aria-hidden', 'true');
        button.appendChild(icon);
        actionsCell.appendChild(button);
    });
    row.appendChild(actionsCell);
    return row;
}

function bindBookingTableActions(tableBody) {
    tableBody.querySelectorAll('.btn-view').forEach(button => {
        button.addEventListener('click', function() {
            const ref = this.dataset.ref;
            const selectedBooking = currentBookingsList.find(booking => booking.ref === ref);
            if (selectedBooking) openFullPageDetails(selectedBooking, this);
        });
    });

    tableBody.querySelectorAll('.btn-delete').forEach(button => {
        button.addEventListener('click', function() {
            if (this.dataset.ref) deleteBooking(this.dataset.ref);
        });
    });
}

function renderTable(bookingsList, page = currentPage) {
    currentBookingsList = bookingsList;

    const totalPages = Math.max(1, Math.ceil((bookingsList?.length || 0) / ITEMS_PER_PAGE));
    page = Math.min(Math.max(page, 1), totalPages);
    currentPage = page;

    const tableBody = document.getElementById('tableBody');
    if (!tableBody) return;
    tableBody.innerHTML = '';

    if (!bookingsList || bookingsList.length === 0) {
        updateBookingResultsSummary(0, false);
        renderBookingEmptyState(false);
        renderPagination([]);
        return;
    }

    const startIndex = (page - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const paginatedList = bookingsList.slice(startIndex, endIndex);
    updateBookingResultsSummary(bookingsList.length, false);

    paginatedList.forEach(booking => tableBody.appendChild(createBookingTableRow(booking)));
    bindBookingTableActions(tableBody);

    // Render pagination controls
    renderPagination(bookingsList);
}

// ========================================================
// 4B. PAGINATION CONTROLS RENDERER
// ========================================================
function renderPagination(bookingsList) {
    const tableContainer = document.querySelector('.table-container');
    if (!tableContainer) return;

    // Remove existing pagination if any
    const existingPagination = tableContainer.querySelector('.pagination-controls');
    if (existingPagination) existingPagination.remove();

    const totalPages = Math.ceil((bookingsList?.length || 0) / ITEMS_PER_PAGE);
    
    if (totalPages <= 1) return; // No pagination needed for single page

    const paginationDiv = document.createElement('div');
    paginationDiv.className = 'pagination-controls';
    paginationDiv.style.cssText = `
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 8px;
        margin-top: 20px;
        padding: 15px;
    `;

    // Previous button
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.innerHTML = '« Previous';
    prevBtn.style.cssText = `
        padding: 8px 12px;
        background: ${currentPage === 1 ? '#e2e8f0' : '#06B6D4'};
        color: ${currentPage === 1 ? '#999' : 'white'};
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        cursor: ${currentPage === 1 ? 'not-allowed' : 'pointer'};
        font-weight: bold;
        transition: background 0.2s;
    `;
    prevBtn.disabled = currentPage === 1;
    prevBtn.addEventListener('click', () => {
        if (currentPage > 1) {
            currentPage--;
            renderTable(bookingsList, currentPage);
        }
    });
    paginationDiv.appendChild(prevBtn);

    renderPaginationPageNumbers(paginationDiv, totalPages, page => {
        renderTable(bookingsList, page);
    });

    // Next button
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.innerHTML = 'Next »';
    nextBtn.style.cssText = `
        padding: 8px 12px;
        background: ${currentPage === totalPages ? '#e2e8f0' : '#06B6D4'};
        color: ${currentPage === totalPages ? '#999' : 'white'};
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        cursor: ${currentPage === totalPages ? 'not-allowed' : 'pointer'};
        font-weight: bold;
        transition: background 0.2s;
    `;
    nextBtn.disabled = currentPage === totalPages;
    nextBtn.addEventListener('click', () => {
        if (currentPage < totalPages) {
            currentPage++;
            renderTable(bookingsList, currentPage);
        }
    });
    paginationDiv.appendChild(nextBtn);

    tableContainer.appendChild(paginationDiv);
}

function renderPaginationPageNumbers(paginationDiv, totalPages, onSelectPage) {
    const pageNumbersContainer = document.createElement('div');
    pageNumbersContainer.style.cssText = 'display: flex; align-items: center; gap: 4px;';

    const visiblePages = new Set([1, totalPages]);
    for (let page = Math.max(1, currentPage - 2); page <= Math.min(totalPages, currentPage + 2); page++) {
        visiblePages.add(page);
    }

    let previousPage = 0;
    [...visiblePages].sort((a, b) => a - b).forEach(page => {
        if (previousPage && page - previousPage > 1) {
            const ellipsis = document.createElement('span');
            ellipsis.textContent = '…';
            ellipsis.setAttribute('aria-hidden', 'true');
            ellipsis.style.padding = '0 4px';
            pageNumbersContainer.appendChild(ellipsis);
        }

        const pageBtn = document.createElement('button');
        pageBtn.type = 'button';
        pageBtn.textContent = page;
        pageBtn.setAttribute('aria-label', `Page ${page}`);
        if (currentPage === page) pageBtn.setAttribute('aria-current', 'page');
        pageBtn.style.cssText = `
            padding: 8px 12px;
            background: ${currentPage === page ? '#06B6D4' : 'white'};
            color: ${currentPage === page ? 'white' : '#0F172A'};
            border: 1px solid #cbd5e1;
            border-radius: 4px;
            cursor: pointer;
            font-weight: ${currentPage === page ? 'bold' : 'normal'};
            transition: background 0.2s;
        `;
        pageBtn.addEventListener('click', () => onSelectPage(page));
        pageNumbersContainer.appendChild(pageBtn);
        previousPage = page;
    });

    paginationDiv.appendChild(pageNumbersContainer);
}

// Pagination for filtered results
function renderPaginationFiltered(filteredList) {
    const tableContainer = document.querySelector('.table-container');
    if (!tableContainer) return;

    // Remove existing pagination if any
    const existingPagination = tableContainer.querySelector('.pagination-controls');
    if (existingPagination) existingPagination.remove();

    const totalPages = Math.ceil((filteredList?.length || 0) / ITEMS_PER_PAGE);
    
    if (totalPages <= 1) return; // No pagination needed for single page

    const paginationDiv = document.createElement('div');
    paginationDiv.className = 'pagination-controls';
    paginationDiv.style.cssText = `
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 8px;
        margin-top: 20px;
        padding: 15px;
    `;

    // Previous button
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.innerHTML = '« Previous';
    prevBtn.style.cssText = `
        padding: 8px 12px;
        background: ${currentPage === 1 ? '#e2e8f0' : '#06B6D4'};
        color: ${currentPage === 1 ? '#999' : 'white'};
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        cursor: ${currentPage === 1 ? 'not-allowed' : 'pointer'};
        font-weight: bold;
        transition: background 0.2s;
    `;
    prevBtn.disabled = currentPage === 1;
    prevBtn.addEventListener('click', () => {
        if (currentPage > 1) {
            currentPage--;
            renderTableFiltered(filteredList);
        }
    });
    paginationDiv.appendChild(prevBtn);

    renderPaginationPageNumbers(paginationDiv, totalPages, page => {
        currentPage = page;
        renderTableFiltered(filteredList);
    });

    // Next button
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.innerHTML = 'Next »';
    nextBtn.style.cssText = `
        padding: 8px 12px;
        background: ${currentPage === totalPages ? '#e2e8f0' : '#06B6D4'};
        color: ${currentPage === totalPages ? '#999' : 'white'};
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        cursor: ${currentPage === totalPages ? 'not-allowed' : 'pointer'};
        font-weight: bold;
        transition: background 0.2s;
    `;
    nextBtn.disabled = currentPage === totalPages;
    nextBtn.addEventListener('click', () => {
        if (currentPage < totalPages) {
            currentPage++;
            renderTableFiltered(filteredList);
        }
    });
    paginationDiv.appendChild(nextBtn);

    tableContainer.appendChild(paginationDiv);
}

// ========================================================
// 5. DELETE ENGINE: MAGBURA NG BOOKING ROW SA DATABASE
// ========================================================
async function deleteBooking(ref) {
    if (confirm(`Sigurado ka bang nais mong burahin ang booking na ${ref}?`)) {
        try {
            const response = await fetch(`${API_URL}/bookings/${ref}`, {
                method: 'DELETE',
                headers: getAuthHeaders()
            });

            const result = await response.json();

            if (response.ok && result.success) {
                alert(`Booking ${ref} successfully deleted!`);
                fetchStatusCounts();
                await fetchBookings();
            } else {
                alert('Delete failed: ' + (result.error || 'Server rejected the request.'));
            }
        } catch (error) {
            console.error("Error deleting booking:", error);
            alert("Naku, nagka-error sa pag-konekta sa server para magbura.");
        }
    }
}

// ========================================================
// 6. DETAILED WORKSPACE VIEW ENGINE (FIXED SAFE POSITIONING)
// ========================================================
function getBookingDetailsFormState() {
    const detailsView = document.getElementById('fullPageDetailsView');
    if (!detailsView) return '';
    return JSON.stringify(Array.from(detailsView.querySelectorAll('input:not([type="hidden"]), select, textarea'))
        .filter(control => !control.closest('#quickQuoteDrawer'))
        .map(control => [control.id, control.value, control.type === 'checkbox' ? control.checked : null]));
}

function closeBookingDetails({ confirmDiscard = true } = {}) {
    if (confirmDiscard && bookingDetailsInitialState !== null &&
        getBookingDetailsFormState() !== bookingDetailsInitialState &&
        !window.confirm('You have unsaved changes. Leave without saving?')) {
        return;
    }

    document.getElementById('fullPageDetailsView').style.display = 'none';
    document.getElementById('systemQuotationView').style.display = 'none';
    document.getElementById('mainDashboardView').style.display = 'block';
    window.requestAnimationFrame(() => {
        window.scrollTo({ top: bookingDetailsReturnScrollY, behavior: 'auto' });
        const focusTarget = bookingDetailsReturnButton?.isConnected
            ? bookingDetailsReturnButton
            : document.getElementById('bookingResultsSummary');
        focusTarget?.focus({ preventScroll: true });
    });
    bookingDetailsReturnButton = null;
    bookingDetailsInitialState = null;
}

function createQuickQuoteButton(bookingRef) {
    const quoteActions = document.getElementById("bookingQuoteActions");
    if (!quoteActions) return null;

    const dropdown = document.createElement('div');
    dropdown.className = 'booking-quote-dropdown';

    const quickQuoteButton = document.createElement('button');
    quickQuoteButton.id = 'dynamicQuickQuoteBtn';
    quickQuoteButton.type = 'button';
    quickQuoteButton.className = 'booking-quote-btn';
    quickQuoteButton.setAttribute('aria-haspopup', 'menu');
    quickQuoteButton.setAttribute('aria-expanded', 'false');
    quickQuoteButton.innerHTML = '<i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> Quote <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>';
    quickQuoteButton.addEventListener('click', () => toggleQuoteMenu(quickQuoteButton));

    const menu = document.createElement('div');
    menu.className = 'booking-quote-menu';
    menu.setAttribute('role', 'menu');

    const manualOption = document.createElement('button');
    manualOption.type = 'button';
    manualOption.className = 'booking-quote-menu-item';
    manualOption.setAttribute('role', 'menuitem');
    manualOption.textContent = 'Manual';
    manualOption.addEventListener('click', () => {
        closeQuoteMenu();
        openQuickQuote(currentQuotingRef || bookingRef);
    });

    const systemOption = document.createElement('button');
    systemOption.type = 'button';
    systemOption.className = 'booking-quote-menu-item';
    systemOption.setAttribute('role', 'menuitem');
    systemOption.textContent = 'In-System';
    systemOption.addEventListener('click', () => {
        closeQuoteMenu();
        openSystemQuotation(currentQuotingRef || bookingRef);
    });

    menu.append(manualOption, systemOption);
    dropdown.append(quickQuoteButton, menu);
    quoteActions.replaceChildren(dropdown);
    quoteActions.hidden = false;
    return quickQuoteButton;
}

function toggleQuoteMenu(button) {
    const menu = button?.parentElement?.querySelector('.booking-quote-menu');
    if (!menu) return;
    const isOpen = menu.classList.toggle('is-open');
    button.setAttribute('aria-expanded', String(isOpen));
}

function closeQuoteMenu() {
    document.querySelectorAll('.booking-quote-menu.is-open').forEach(menu => {
        menu.classList.remove('is-open');
        menu.closest('.booking-quote-dropdown')?.querySelector('.booking-quote-btn')?.setAttribute('aria-expanded', 'false');
    });
}

function updateQuickQuoteButtonVisibility(status) {
    let quickQuoteButton = document.getElementById("dynamicQuickQuoteBtn");
    const quoteActions = document.getElementById("bookingQuoteActions");
    const isOpenBooking = String(status || "").trim().toLowerCase() === "open";

    if (isOpenBooking && !quickQuoteButton) {
        quickQuoteButton = createQuickQuoteButton(currentQuotingRef);
    }
    if (quoteActions) quoteActions.hidden = !isOpenBooking;
    if (!isOpenBooking) closeQuoteMenu();
}

async function loadBookingLocationOptions() {
    const { response, data } = await requestWithFallback('/rates', {
        headers: getAuthHeaders()
    });

    if (!response.ok) {
        throw new Error(data.error || `Unable to load self-drive locations: ${response.status}`);
    }

    const rates = data.rates || {};
    const pickup = Array.isArray(rates.selfDriveDelivery) ? rates.selfDriveDelivery : [];
    const returns = Array.isArray(rates.selfDriveReturn) ? rates.selfDriveReturn : [];
    if (!pickup.length || !returns.length) {
        throw new Error('Self-drive pick-up and return locations are not configured.');
    }

    return { pickup, returns };
}

function populateBookingLocationSelect(selectId, options, selectedValue) {
    const select = document.getElementById(selectId);
    if (!select) return;

    select.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select location';
    select.appendChild(placeholder);

    const optionValues = new Set();
    options.forEach((locationOption) => {
        const location = String(locationOption?.location || '').trim();
        if (!location || optionValues.has(location)) return;

        const option = document.createElement('option');
        option.value = location;
        option.textContent = location;
        select.appendChild(option);
        optionValues.add(location);
    });

    const currentValue = String(selectedValue || '').trim();
    if (currentValue && !optionValues.has(currentValue)) {
        const savedOption = document.createElement('option');
        savedOption.value = currentValue;
        savedOption.textContent = `Saved location: ${currentValue}`;
        select.appendChild(savedOption);
    }

    select.value = currentValue;
}

function setBookingLocationValue(type, value) {
    const isPickup = type === 'pickup';
    const input = document.getElementById(isPickup ? 'fpPickAddr' : 'fpReturnAddr');
    const select = document.getElementById(isPickup ? 'fpPickAddrSelect' : 'fpReturnAddrSelect');
    const currentValue = String(value || '').trim();

    if (input) input.value = currentValue;
    if (!select) return;

    const hasOption = Array.from(select.options).some(option => option.value === currentValue);
    if (currentValue && !hasOption) {
        const savedOption = document.createElement('option');
        savedOption.value = currentValue;
        savedOption.textContent = `Saved location: ${currentValue}`;
        select.appendChild(savedOption);
    }
    select.value = currentValue;
}

function getBookingLocationValue(type) {
    const isPickup = type === 'pickup';
    const isSelfDrive = document.getElementById('fpRentalType')?.value !== 'with-driver';
    const input = document.getElementById(isPickup ? 'fpPickAddr' : 'fpReturnAddr');
    const select = document.getElementById(isPickup ? 'fpPickAddrSelect' : 'fpReturnAddrSelect');
    return isSelfDrive ? (select?.value || '') : (input?.value.trim() || '');
}

function toggleBookingLocationControl(type, isSelfDrive) {
    const isPickup = type === 'pickup';
    const input = document.getElementById(isPickup ? 'fpPickAddr' : 'fpReturnAddr');
    const select = document.getElementById(isPickup ? 'fpPickAddrSelect' : 'fpReturnAddrSelect');
    if (!input || !select) return;

    if (isSelfDrive) {
        if (input.value.trim()) setBookingLocationValue(type, input.value);
        select.hidden = false;
        input.hidden = true;
    } else {
        if (select.value) input.value = select.value;
        select.hidden = true;
        input.hidden = false;
    }
}

function populateBookingLocationOptions(options, pickupValue, returnValue) {
    populateBookingLocationSelect('fpPickAddrSelect', options.pickup, pickupValue);
    populateBookingLocationSelect('fpReturnAddrSelect', options.returns, returnValue);
    setBookingLocationValue('pickup', pickupValue);
    setBookingLocationValue('return', returnValue);
}

async function populateBookingAssignedVehicleOptions(selectedVehicleId, requestedVehicleId) {
    const select = document.getElementById('fpAssignedVehicle');
    if (!select) return;
    select.disabled = true;
    select.replaceChildren(new Option('Not assigned', ''));
    const { response, data } = await requestJson('/vehicles', { headers: getAuthHeaders() });
    if (!response.ok || !Array.isArray(data.vehicles)) {
        throw new Error(data.error || 'Unable to load the fleet for booking assignment.');
    }

    const availableVehicles = data.vehicles.filter(vehicle =>
        String(vehicle.status || '').toLowerCase() === 'available' ||
        vehicle.id === selectedVehicleId
    );
    select.replaceChildren(new Option('Not assigned', ''));
    if (requestedVehicleId && !selectedVehicleId) {
        const requestedVehicle = data.vehicles.find(vehicle => vehicle.id === requestedVehicleId);
        const description = requestedVehicle
            ? `${requestedVehicle.make || ''} ${requestedVehicle.model || ''} (${requestedVehicle.plate || 'requested'})`
            : 'Customer vehicle request';
        select.options[0].textContent = `Not assigned — customer requested ${description}`;
    }
    availableVehicles.forEach(vehicle => {
        const option = new Option(
            `${vehicle.make || ''} ${vehicle.model || ''} · ${vehicle.plate || ''} · ${vehicle.status || 'Available'}`,
            vehicle.id
        );
        option.dataset.make = vehicle.make || '';
        option.dataset.model = vehicle.model || '';
        option.dataset.vehicleType = vehicle.type || '';
        select.add(option);
    });
    select.value = selectedVehicleId || '';
    select.disabled = false;
}

async function openFullPageDetails(booking, sourceButton = null) {
    let locationOptions = { pickup: [], returns: [] };
    try {
        locationOptions = await loadBookingLocationOptions();
    } catch (error) {
        console.error('Unable to load self-drive location options:', error);
        showNotificationToast('Could not load location choices. Saved locations are preserved; please try again later.', 'error');
    }
    populateBookingLocationOptions(
        locationOptions,
        booking.pickup_address || '',
        booking.return_address && booking.return_address !== '—' ? booking.return_address : ''
    );
    try {
        await populateBookingAssignedVehicleOptions(booking.vehicleId || '', booking.requestedVehicleId || '');
    } catch (error) {
        console.error('Unable to load fleet options for booking assignment:', error);
        showNotificationToast(error.message || 'Unable to load the fleet for booking assignment.', 'error');
    }

    bookingDetailsReturnScrollY = window.scrollY;
    bookingDetailsReturnButton = sourceButton;
    bookingDetailsInitialState = null;
    currentQuotingRef = booking.ref;
    document.getElementById("fpRef").innerText = booking.ref;
    document.getElementById("fpEditRef").value = booking.ref;

    document.getElementById("fpName").value = booking.name || "";
    const cancellationNotice = document.getElementById('customerCancellationRequestNotice');
    if (cancellationNotice) {
        cancellationNotice.hidden = !booking.cancellationRequestedAt;
        cancellationNotice.textContent = booking.cancellationRequestedAt
            ? `Customer requested cancellation on ${new Date(booking.cancellationRequestedAt).toLocaleString()}.`
            : '';
    }
    const fpStatus = document.getElementById("fpStatus");
    const bookingStatus = booking.status || "Open";
    if (fpStatus) {
        let statusExists = false;
        for (let i = 0; i < fpStatus.options.length; i++) {
            if (fpStatus.options[i].value === bookingStatus) {
                statusExists = true;
                break;
            }
        }

        if (!statusExists && bookingStatus) {
            const newStatusOption = document.createElement("option");
            newStatusOption.value = bookingStatus;
            newStatusOption.text = bookingStatus;
            fpStatus.add(newStatusOption);
        }

        fpStatus.value = bookingStatus;
    }
    document.getElementById("fpContact").value = booking.contact_no || "";
    document.getElementById("fpEmail").value = booking.email || "";
    
    const rawRental = (booking.rentalType || '').toLowerCase();
    if (rawRental.includes('driver') || rawRental === 'with-driver') {
        document.getElementById("fpRentalType").value = "with-driver";
        toggleReturnScheduleVisibility("with-driver");
    } else {
        document.getElementById("fpRentalType").value = "self-drive";
        toggleReturnScheduleVisibility("self-drive");
    }

    const vehicleSelect = document.getElementById("fpVehicleType");
    const currentVehicle = booking.vehicleType || "sedan";
    
    let optExists = false;
    for (let i = 0; i < vehicleSelect.options.length; i++) {
        if (vehicleSelect.options[i].value.toLowerCase() === currentVehicle.toLowerCase()) {
            optExists = true;
            vehicleSelect.value = vehicleSelect.options[i].value; 
            break;
        }
    }
    
    if (!optExists && currentVehicle) {
        const newOpt = document.createElement('option');
        newOpt.value = currentVehicle;
        newOpt.text = currentVehicle;
        vehicleSelect.add(newOpt);
        vehicleSelect.value = currentVehicle;
    }

    const areaSelect = document.getElementById("fpArea");
    const currentArea = (booking.area || "").trim();
    const matchingAreaOption = Array.from(areaSelect.options).find(option =>
        option.value.toLowerCase() === currentArea.toLowerCase()
    );

    if (matchingAreaOption) {
        areaSelect.value = matchingAreaOption.value;
    } else {
        areaSelect.value = currentArea;
    }
    
    document.getElementById("fpServiceOption").value = booking.serviceOption || "—";
    document.getElementById("fpPassengers").value = booking.passengers && booking.passengers !== "—" ? booking.passengers : "";

    document.getElementById("fpPickDate").value = booking.pickup_date || "";
    document.getElementById("fpPickTime").value = booking.pickup_time || "";
    setBookingLocationValue('pickup', booking.pickup_address || '');
    document.getElementById("fpPickLocationAddr").value = booking.pickup_location_address && booking.pickup_location_address !== "—" ? booking.pickup_location_address : "";
    document.getElementById("fpPickFlightNumber").value = booking.pickup_flight_number && booking.pickup_flight_number !== "—" ? booking.pickup_flight_number : "";

    // Mula sa dating fpReturnDate, fpReturnTime, fpReturnAddr:
    document.getElementById("fpReturnDate").value = booking.return_date && booking.return_date !== "—" ? booking.return_date : "";
    document.getElementById("fpReturnTime").value = booking.return_time && booking.return_time !== "—" ? booking.return_time : "";
    setBookingLocationValue('return', booking.return_address && booking.return_address !== "—" ? booking.return_address : '');
    document.getElementById("fpReturnLocationAddr").value = booking.return_location_address && booking.return_location_address !== "—" ? booking.return_location_address : "";
    document.getElementById("fpReturnFlightNumber").value = booking.return_flight_number && booking.return_flight_number !== "—" ? booking.return_flight_number : "";

    document.getElementById("fpDetails").value = booking.itinerary || "";
    document.getElementById('systemQuotationView').style.display = 'none';
    const quoteDrawer = document.getElementById('quickQuoteDrawer');
    if (quoteDrawer) {
        quoteDrawer.style.display = 'none';
        quoteDrawer.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('quick-quote-open');
    const proofSection = document.getElementById('bookingPaymentProofs');
    const proofList = document.getElementById('bookingPaymentProofList');
    if (proofSection && proofList) {
        proofList.replaceChildren();
        const proofs = Array.isArray(booking.paymentProofs) ? booking.paymentProofs : [];
        proofSection.hidden = proofs.length === 0;
        proofs.forEach(proof => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn-secondary';
            button.textContent = proof.originalName || 'View payment proof';
            button.addEventListener('click', () => openBookingPaymentProof(booking.ref, proof.filename));
            proofList.appendChild(button);
        });
    }

    const oldBtn = document.getElementById("dynamicQuickQuoteBtn");
    if (oldBtn) oldBtn.remove();

    updateQuickQuoteButtonVisibility(bookingStatus);

    document.getElementById("mainDashboardView").style.display = "none";
    document.getElementById("fullPageDetailsView").style.display = "block";
    bookingDetailsInitialState = getBookingDetailsFormState();
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.getElementById('bookingDetailsTitle')?.focus({ preventScroll: true });

    // Load saved quote if exists (after UI is displayed)
    setTimeout(() => loadSavedQuote(booking.ref), 100);
}

async function openBookingPaymentProof(ref, filename) {
    try {
        const response = await fetch(
            `${API_URL}/bookings/${encodeURIComponent(ref)}/payment-proof/${encodeURIComponent(filename)}`,
            { headers: getAuthHeaders() }
        );
        if (!response.ok) throw new Error('Unable to open the payment proof.');
        const objectUrl = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = objectUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (error) {
        console.error('Unable to open customer payment proof:', error);
        showNotificationToast(error.message || 'Unable to open payment proof.', 'error');
    }
}

// ========================================================
// LOAD SAVED QUOTE FUNCTION
// ========================================================
async function loadSavedQuote(bookingRef) {
    if (!bookingRef) {
        console.warn("No booking reference provided to loadSavedQuote");
        return;
    }

    try {
        const token = localStorage.getItem('authToken');
        if (!token) {
            console.warn("No token found for quote retrieval");
            document.getElementById("savedQuoteSection").style.display = "none";
            return;
        }

        const response = await fetch(`${API_URL}/quotes/${bookingRef}`, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        if (response.ok) {
            const result = await response.json();
            if (result.success && result.quote) {
                const quote = result.quote;
                const savedQuoteSection = document.getElementById("savedQuoteSection");
                const missingSavedQuoteNotice = document.getElementById("missingSavedQuoteNotice");
                const savedQuoteAmount = document.getElementById("savedQuoteAmount");
                const savedQuoteDate = document.getElementById("savedQuoteDate");

                if (savedQuoteSection && savedQuoteAmount && savedQuoteDate) {
                    savedQuoteAmount.innerText = quote.totalAmount;
                    const savedDate = new Date(quote.savedAt).toLocaleString('en-US', { 
                        year: 'numeric', 
                        month: 'short', 
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: true
                    });
                    savedQuoteDate.innerText = savedDate;
                    savedQuoteSection.style.display = "block";
                    if (missingSavedQuoteNotice) missingSavedQuoteNotice.style.display = "none";
                    if (DEBUG) console.log("Quote loaded successfully:", quote.totalAmount);
                } else {
                    console.warn("HTML elements for saved quote not found");
                }
            } else {
                showMissingSavedQuoteNotice();
            }
        } else if (response.status === 404) {
            showMissingSavedQuoteNotice();
        } else {
            throw new Error(`Unable to load saved quote: ${response.status}`);
        }
    } catch (error) {
        console.error("Error loading saved quote:", error);
        const savedQuoteSection = document.getElementById("savedQuoteSection");
        const missingSavedQuoteNotice = document.getElementById("missingSavedQuoteNotice");
        if (savedQuoteSection) savedQuoteSection.style.display = "none";
        if (missingSavedQuoteNotice) missingSavedQuoteNotice.style.display = "none";
    }
}

function showMissingSavedQuoteNotice() {
    const savedQuoteSection = document.getElementById("savedQuoteSection");
    const missingSavedQuoteNotice = document.getElementById("missingSavedQuoteNotice");
    if (savedQuoteSection) savedQuoteSection.style.display = "none";
    if (missingSavedQuoteNotice) {
        missingSavedQuoteNotice.style.display =
            document.getElementById("fpStatus")?.value === "Quoted" ? "block" : "none";
    }
}

async function hasSavedQuote(bookingRef) {
    const response = await fetch(`${API_URL}/quotes/${bookingRef}`, {
        method: 'GET',
        headers: getAuthHeaders()
    });

    if (response.status === 404) return false;

    const result = await response.json();
    if (!response.ok || !result.success) {
        throw new Error(result.error || `Unable to verify saved quote: ${response.status}`);
    }
    return Boolean(result.quote);
}

document.getElementById("fpSaveBtn").addEventListener("click", async () => {
    const refFlag = document.getElementById("fpEditRef").value;
    const selectedStatus = document.getElementById("fpStatus").value;

    if (refFlag !== "NEW_BOOKING_FLAG" && selectedStatus === "Quoted") {
        try {
            if (!(await hasSavedQuote(refFlag))) {
                showMissingSavedQuoteNotice();
                showNotificationToast("Save a quotation with Quick Cost Quote before marking this booking Quoted.", "warning");
                return;
            }
        } catch (error) {
            console.error("Error verifying saved quote before booking save:", error);
            showNotificationToast("Could not verify the saved quotation. Please try again.", "error");
            return;
        }
    }
    
    const updatedData = {
        name: document.getElementById("fpName").value,
        client_name: document.getElementById("fpName").value, 
        status: selectedStatus,
        contact_no: document.getElementById("fpContact").value,
        email: document.getElementById("fpEmail").value,
        rentalType: document.getElementById("fpRentalType").value,
        vehicleType: document.getElementById("fpVehicleType").value,
        area: document.getElementById("fpArea").value.toLowerCase(),
        serviceOption: document.getElementById("fpServiceOption").value,
        passengers: document.getElementById("fpPassengers").value || "—",
        pickup_date: document.getElementById("fpPickDate").value,
        pickup_time: document.getElementById("fpPickTime").value,
        pickup_address: getBookingLocationValue('pickup'),
        pickup_location_address: document.getElementById("fpPickLocationAddr").value,
        pickup_flight_number: document.getElementById("fpPickFlightNumber").value,
        return_date: document.getElementById("fpReturnDate").value || "—", returnDate: document.getElementById("fpReturnDate").value || "—",
        return_time: document.getElementById("fpReturnTime").value || "—", returnTime: document.getElementById("fpReturnTime").value || "—",
        return_address: getBookingLocationValue('return') || "—", returnAddress: getBookingLocationValue('return') || "—",
        return_location_address: document.getElementById("fpReturnLocationAddr").value || "—",
        return_flight_number: document.getElementById("fpReturnFlightNumber").value || "—",
        itinerary: document.getElementById("fpDetails").value
    };
    const assignedVehicleSelect = document.getElementById('fpAssignedVehicle');
    if (assignedVehicleSelect && !assignedVehicleSelect.disabled) {
        updatedData.vehicleId = assignedVehicleSelect.value;
    }

    try {
        let response;
        if (refFlag === "NEW_BOOKING_FLAG") {
            response = await fetch(`${API_URL}/bookings`, {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify(updatedData)
            });
        } else {
            response = await fetch(`${API_URL}/bookings/${refFlag}`, {
                method: 'PUT',
                headers: getAuthHeaders(),
                body: JSON.stringify(updatedData)
            });
        }

        const result = await response.json();

        if (response.ok && result.success) {
            alert(refFlag === "NEW_BOOKING_FLAG" ? "New booking created successfully!" : "Changes saved successfully!");

            // Refresh counts
            fetchStatusCounts();

            // Update local lists with the saved booking returned from server
            const savedBooking = result.booking;
                if (savedBooking) {
                // Update or insert into currentBookingsList
                const idx = currentBookingsList.findIndex(b => b.ref === savedBooking.ref);
                if (idx !== -1) {
                    currentBookingsList[idx] = savedBooking;
                } else {
                    // New booking: add to the beginning so it appears on top if current filters allow
                    currentBookingsList.unshift(savedBooking);
                }

                    // If new booking was just created, update currentQuotingRef so PDF/downloads use the real ref
                    if (refFlag === "NEW_BOOKING_FLAG") {
                        currentQuotingRef = savedBooking.ref;
                        if (DEBUG) console.log('Updated currentQuotingRef to', currentQuotingRef);
                    }

                // If filters are active, recompute filtered list and re-render while preserving currentPage
                const filters = getBookingFilterState();
                const filtersActive = Object.values(filters).some(Boolean);

                if (filtersActive) {
                    const recomputed = currentBookingsList.filter(booking => bookingMatchesFilters(booking, filters));

                    currentFilteredList = recomputed;
                    renderTableFiltered(currentFilteredList);
                } else {
                    // No active filters — render bookings list preserving the current page
                    renderTable(currentBookingsList, currentPage);
                }
            } else {
                // Fallback: refetch if server didn't return booking data
                await fetchBookings();
            }
            closeBookingDetails({ confirmDiscard: false });
        } else {
            alert("Failed to save: " + (result.error || "Server rejected."));
        }
    } catch (error) {
        console.error("Error saving booking:", error);
        alert("Nagka-error sa pagkonekta sa server sa pag-save.");
    }
});

// INITIAL PAGE TRIGGERS ON LOAD
document.addEventListener("DOMContentLoaded", () => {
    initializeFilterPopovers();
    renderStatusPills(BOOKING_STATUS_OPTIONS);
    fetchStatusCounts();
    fetchBookings();

    const searchBar = document.getElementById("searchBar");
    const filterService = document.getElementById("filterService");
    const filterType = document.getElementById("filterType");
    const filterArea = document.getElementById("filterArea");
    const filterStartDate = document.getElementById("filterStartDate");
    const filterEndDate = document.getElementById("filterEndDate");
    const moreFiltersBtn = document.getElementById("moreFiltersBtn");
    const advancedFilters = document.getElementById("advancedFilters");
    const fpRentalType = document.getElementById("fpRentalType");

    if (fpRentalType) {
        fpRentalType.addEventListener("change", (e) => {
            toggleReturnScheduleVisibility(e.target.value);
        });
    }

    if (searchBar) searchBar.addEventListener("input", filterCurrentBookings);
    if (filterService) filterService.addEventListener("change", filterCurrentBookings);
    if (filterType) filterType.addEventListener("change", filterCurrentBookings);
    if (filterArea) filterArea.addEventListener("change", filterCurrentBookings);
    if (filterStartDate && filterEndDate) {
        const syncDateConstraints = () => {
            filterEndDate.min = filterStartDate.value;
            filterStartDate.max = filterEndDate.value;
        };

        filterStartDate.addEventListener("change", () => {
            syncDateConstraints();
            if (filterEndDate.value && filterEndDate.value < filterStartDate.value) filterEndDate.value = '';
            filterCurrentBookings();
        });
        filterEndDate.addEventListener("change", () => {
            syncDateConstraints();
            if (filterStartDate.value && filterStartDate.value > filterEndDate.value) filterStartDate.value = '';
            filterCurrentBookings();
        });
    }
    if (moreFiltersBtn && advancedFilters) {
        moreFiltersBtn.addEventListener("click", () => {
            const isExpanded = moreFiltersBtn.getAttribute('aria-expanded') === 'true';
            moreFiltersBtn.setAttribute('aria-expanded', String(!isExpanded));
            advancedFilters.hidden = isExpanded;
        });
    }
    document.getElementById('clearBookingFiltersBtn')?.addEventListener('click', clearBookingFilters);

    // INCLUSIONS TABLE MANAGER EFFECT
    const incExcTable = document.getElementById('incExcTableBody');
    if (incExcTable) {
        incExcTable.addEventListener('change', function(e) {
            const target = e.target;
            if (target.classList.contains('inc-check')) {
                const row = target.closest('tr');
                const excCheckbox = row.querySelector('.exc-check');
                if (target.checked && excCheckbox) excCheckbox.checked = false;
            } else if (target.classList.contains('exc-check')) {
                const row = target.closest('tr');
                const incCheckbox = row.querySelector('.inc-check');
                if (target.checked && incCheckbox) incCheckbox.checked = false;
            }
        });
    }

    // New Booking Menu Toggle
    const newBookingBtn = document.getElementById("newBookingBtn");
    const newBookingMenu = document.getElementById("newBookingMenu");

    if (newBookingBtn && newBookingMenu) {
        newBookingBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            newBookingMenu.classList.toggle("show");
        });
    }

    window.addEventListener("click", () => {
        if (newBookingMenu) newBookingMenu.classList.remove("show");
    });

    // Triggers for rental type selection
    const pickSelfDrive = document.getElementById("pickSelfDrive");
    const pickWithDriver = document.getElementById("pickWithDriver");

    if (pickSelfDrive) {
        pickSelfDrive.addEventListener("click", (e) => {
            e.preventDefault();
            prepareNewBookingForm("self-drive");
        });
    }

    if (pickWithDriver) {
        pickWithDriver.addEventListener("click", (e) => {
            e.preventDefault();
            prepareNewBookingForm("with-driver");
        });
    }
});

// ========================================================
// ENGINE: MAGASING AT MAG-FILTER NG MGA BOOKINGS SA SCREEN
// ========================================================
function filterCurrentBookings() {
    currentPage = 1;
    applyBookingFilters(currentBookingsList);
}

function renderTableFiltered(filteredList) {
    currentFilteredList = filteredList; // Store filtered list for pagination
    
    const tableBody = document.getElementById('tableBody');
    if (!tableBody) return;
    tableBody.innerHTML = '';

    const totalPages = Math.max(1, Math.ceil((filteredList?.length || 0) / ITEMS_PER_PAGE));
    currentPage = Math.min(Math.max(currentPage, 1), totalPages);
    updateBookingResultsSummary(filteredList?.length || 0, true);

    if (!filteredList || filteredList.length === 0) {
        renderBookingEmptyState(true);
        renderPagination([]);
        return;
    }

    // Calculate pagination
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const paginatedList = filteredList.slice(startIndex, endIndex);

    paginatedList.forEach(booking => tableBody.appendChild(createBookingTableRow(booking)));
    bindBookingTableActions(tableBody);

    // Render pagination for filtered results
    renderPaginationFiltered(filteredList);
}

document.getElementById("btnBackToDashboard").addEventListener("click", () => {
    closeBookingDetails();
});

// ========================================================
// 8. COPY TO CLIPBOARD ENGINE
// ========================================================
document.getElementById("btnCopyDetails").addEventListener("click", async () => {
    const ref = document.getElementById("fpRef").innerText;
    const name = document.getElementById("fpName").value || "—";
    const contact = document.getElementById("fpContact").value || "—";
    
    const rawRental = document.getElementById("fpRentalType").value;
    const rentalType = rawRental === "with-driver" ? "With Driver" : "Self-Drive";
    
    const vehicleType = document.getElementById("fpVehicleType").value || "—";
    const serviceOption = document.getElementById("fpServiceOption").value || "—";
    const passengers = document.getElementById("fpPassengers").value || "—";
    
    const pickDate = document.getElementById("fpPickDate").value || "—";
    const pickTime = document.getElementById("fpPickTime").value || "—";
    const pickAddr = getBookingLocationValue('pickup') || "—";
    
    const retDate = document.getElementById("fpReturnDate").value || "—";
    const retTime = document.getElementById("fpReturnTime").value || "—";
    const retAddr = getBookingLocationValue('return') || "—";
    
    const itinerary = document.getElementById("fpDetails").value || "—";

    let copyText = `Reference #: ${ref}\nType: ${rentalType}\n`;
    if (rawRental === "with-driver") {
        copyText += `Service Option: ${serviceOption}\nPassengers: ${passengers}\n`;
    }
    copyText += `Vehicle Type: ${vehicleType}\n\n`;
    copyText += `Client Name: ${name}\nContact No: ${contact}\n`;
    copyText += `Pickup Date/Time: ${pickDate} @ ${pickTime}\nPickup Location: ${pickAddr}\n`;
    if (rawRental !== "with-driver") {
        copyText += `Return Date/Time: ${retDate} @ ${retTime}\nReturn Location: ${retAddr}\n`;
    }
    copyText += `\nDestination/Itinerary details:\n${itinerary}\n`;

    try {
        await navigator.clipboard.writeText(copyText);
        const copyBtn = document.getElementById("btnCopyDetails");
        copyBtn.innerHTML = `<i class="fa-solid fa-check" style="color: #10b981;"></i>`;
        setTimeout(() => { copyBtn.innerHTML = `<i class="fa-solid fa-copy"></i>`; }, 2000);
    } catch (err) {
        alert("Unable to copy details. Please try again.");
    }
});

// ========================================================
// 9. QUICK QUOTE CALCULATOR INLINE LOGIC TRIGGER
// ========================================================
let currentQuotingRef = null;
let currentQuotingType = "with-driver";

function handleRentalTypeChange() {
    const rentalType = document.getElementById("fpRentalType").value;
    
    if (rentalType === "with-driver") {
        document.getElementById("qqWithDriverSection").style.display = "grid";
        document.getElementById("qqSelfDriveSection").style.display = "none";
    } else {
        document.getElementById("qqWithDriverSection").style.display = "none";
        document.getElementById("qqSelfDriveSection").style.display = "grid";
    }
    
    // Recalculate with the new rental type
    calculateTotalQuote();
    refreshSelfDriveQuoteFromBooking();
}

async function openQuickQuote(refNum) {
    const booking = currentBookingsList.find(b => b.ref === refNum);
    if (!booking) return alert("Booking reference data could not be found.");

    currentQuotingRef = refNum;
    currentQuotingType = booking.rentalType ? booking.rentalType.toLowerCase() : "with-driver";
    
    document.getElementById("qqRefLabel").innerText = refNum;
    
    const drawer = document.getElementById("quickQuoteDrawer");
    drawer.style.display = "flex";
    drawer.setAttribute('aria-hidden', 'false');
    document.body.classList.add('quick-quote-open');

    if (currentQuotingType === "with-driver" || currentQuotingType === "with driver") {
        document.getElementById("qqWithDriverSection").style.display = "grid";
        document.getElementById("qqSelfDriveSection").style.display = "none";
    } else {
        document.getElementById("qqWithDriverSection").style.display = "none";
        document.getElementById("qqSelfDriveSection").style.display = "grid";
        try {
            const { response, data } = await requestWithFallback('/rates', {
                headers: getAuthHeaders()
            });
            if (!response.ok) {
                throw new Error(data.error || `Unable to load rates: ${response.status}`);
            }
            _currentRates = data.rates || {};
            _currentRates.airportTransfers = Array.isArray(_currentRates.airportTransfers) ? _currentRates.airportTransfers : [];
            _currentRates.inboundOutbound = Array.isArray(_currentRates.inboundOutbound) ? _currentRates.inboundOutbound : [];
            _currentRates.withDriver = Array.isArray(_currentRates.withDriver) ? _currentRates.withDriver : [];
            _currentRates.selfDrive = Array.isArray(_currentRates.selfDrive) ? _currentRates.selfDrive : [];
            _currentRates.selfDriveDelivery = Array.isArray(_currentRates.selfDriveDelivery) ? _currentRates.selfDriveDelivery : [];
            _currentRates.selfDriveReturn = Array.isArray(_currentRates.selfDriveReturn) ? _currentRates.selfDriveReturn : [];
            _currentRates.addOns = Array.isArray(_currentRates.addOns) ? _currentRates.addOns : [];
            _currentRates.selfDriveDiscountRules = Array.isArray(_currentRates.selfDriveDiscountRules)
                ? _currentRates.selfDriveDiscountRules
                : [];
            _currentRates.overtimeRates = normalizeOvertimeRateConfigs(_currentRates);
            normalizeSelfDriveTierRates(_currentRates);
            syncSelfDriveOvertimeRates(_currentRates);
            applySelfDriveRatesToQuote();
        } catch (error) {
            console.error('Unable to load self-drive quote rates:', error);
            showNotificationToast(error.message || 'Could not load self-drive rates. Calculator values remain editable.', 'error');
        }
    }

    calculateTotalQuote();

    setTimeout(() => {
        drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 50);
}

function getSelfDriveDurationFromBooking() {
    const pickupDate = document.getElementById('fpPickDate')?.value;
    const pickupTime = document.getElementById('fpPickTime')?.value || '00:00';
    const returnDate = document.getElementById('fpReturnDate')?.value;
    const returnTime = document.getElementById('fpReturnTime')?.value || '00:00';
    if (!pickupDate || !returnDate) return { days: 1, overtimeHours: 0 };

    const pickup = new Date(`${pickupDate}T${pickupTime}`);
    const returns = new Date(`${returnDate}T${returnTime}`);
    const durationMinutes = (returns.getTime() - pickup.getTime()) / (60 * 1000);
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return { days: 1, overtimeHours: 0 };

    const wholeDays = Math.floor(durationMinutes / (24 * 60));
    const excessMinutes = wholeDays > 0 ? durationMinutes - wholeDays * 24 * 60 : 0;
    return normalizeSelfDriveOvertime(
        Math.max(1, wholeDays),
        roundSelfDriveOvertimeHours(excessMinutes)
    );
}

function getSelfDriveRateForBooking() {
    const selfDriveRates = Array.isArray(_currentRates?.selfDrive) ? _currentRates.selfDrive : [];
    const selectedVehicleType = String(document.getElementById('fpVehicleType')?.value || '').trim();
    const assignedSelect = document.getElementById('fpAssignedVehicle');
    const assignedOption = assignedSelect?.selectedOptions?.[0];
    const assignedType = String(assignedOption?.dataset.vehicleType || '').trim();
    const requestedType = assignedType || selectedVehicleType;
    return getSystemQuoteVehicleRate({
        vehicleType: requestedType,
        bookingArea: document.getElementById('fpArea')?.value || ''
    }, { selfDrive: selfDriveRates }, getSelfDriveDurationFromBooking().days);
}

function getSelfDriveFee(group, location) {
    const normalizedLocation = String(location || '').trim();
    if (!normalizedLocation) return 0;
    const rows = Array.isArray(_currentRates?.[group]) ? _currentRates[group] : [];
    const match = rows.find(row => String(row.location || '').trim() === normalizedLocation);
    return Number(match?.rate) || 0;
}

function getSelfDriveDiscountAmount(days, dailyRate) {
    const rules = Array.isArray(_currentRates?.selfDriveDiscountRules) ? _currentRates.selfDriveDiscountRules : [];
    const rule = rules.find(item => {
        const minDays = Number(item.minDays);
        const maxDays = item.maxDays === null || item.maxDays === '' || item.maxDays === undefined
            ? Infinity
            : Number(item.maxDays);
        return Number.isFinite(minDays) && days >= minDays && days <= maxDays;
    });
    if (!rule) return 0;

    const value = Number(rule.value) || 0;
    const baseTotal = Math.max(0, dailyRate * days);
    const discount = rule.discountType === 'fixed' ? value : baseTotal * value / 100;
    return Math.round(Math.min(baseTotal, Math.max(0, discount)) * 100) / 100;
}

function updateSelfDriveDiscountFromDays() {
    const days = Number(document.getElementById('qqSelfDays')?.value) || 1;
    const dailyRate = Number(document.getElementById('qqSelfUnitBase')?.value) || 0;
    const discount = document.getElementById('qqSelfDiscount');
    if (discount) discount.value = getSelfDriveDiscountAmount(days, dailyRate);
    calculateTotalQuote();
}

function applySelfDriveRatesToQuote() {
    const duration = getSelfDriveDurationFromBooking();
    const vehicleRate = getSelfDriveRateForBooking();
    const unitBase = document.getElementById('qqSelfUnitBase');
    const overtime = document.getElementById('qqSelfOvertime');
    const days = document.getElementById('qqSelfDays');
    const overtimeHours = document.getElementById('qqSelfOtHours');
    const delivery = document.getElementById('qqSelfDelivery');
    const returnFee = document.getElementById('qqSelfReturn');
    const discount = document.getElementById('qqSelfDiscount');
    if (unitBase) unitBase.value = Number(vehicleRate?.dailyRate) || 0;
    if (overtime) overtime.value = Number(vehicleRate?.overtimeRate) || 0;
    if (days) days.value = duration.days;
    if (overtimeHours) overtimeHours.value = duration.overtimeHours;
    if (delivery) delivery.value = getSelfDriveFee('selfDriveDelivery', getBookingLocationValue('pickup'));
    if (returnFee) returnFee.value = getSelfDriveFee('selfDriveReturn', getBookingLocationValue('return'));
    if (discount) discount.value = getSelfDriveDiscountAmount(duration.days, Number(unitBase?.value) || 0);
    calculateTotalQuote();
}

function refreshSelfDriveQuoteFromBooking() {
    const drawer = document.getElementById('quickQuoteDrawer');
    if (!drawer || drawer.style.display === 'none' || document.getElementById('fpRentalType')?.value === 'with-driver') return;
    if (!_currentRates) return;

    const duration = getSelfDriveDurationFromBooking();
    const days = document.getElementById('qqSelfDays');
    const overtimeHours = document.getElementById('qqSelfOtHours');
    const delivery = document.getElementById('qqSelfDelivery');
    const returnFee = document.getElementById('qqSelfReturn');
    const discount = document.getElementById('qqSelfDiscount');
    const unitBase = document.getElementById('qqSelfUnitBase');
    const overtime = document.getElementById('qqSelfOvertime');
    const vehicleRate = getSelfDriveRateForBooking();
    if (days) days.value = duration.days;
    if (overtimeHours) overtimeHours.value = duration.overtimeHours;
    if (delivery) delivery.value = getSelfDriveFee('selfDriveDelivery', getBookingLocationValue('pickup'));
    if (returnFee) returnFee.value = getSelfDriveFee('selfDriveReturn', getBookingLocationValue('return'));
    if (unitBase) unitBase.value = Number(vehicleRate?.dailyRate) || 0;
    if (overtime) overtime.value = Number(vehicleRate?.overtimeRate) || 0;
    if (discount) discount.value = getSelfDriveDiscountAmount(duration.days, Number(unitBase?.value) || 0);
    calculateTotalQuote();
}

let _systemQuoteContext = null;
let _systemQuoteDirty = false;

function setSystemQuoteDirty(isDirty) {
    _systemQuoteDirty = isDirty;
    const button = document.querySelector('.system-quote-summary-top .btn-primary');
    const status = document.getElementById('sqRecalculateStatus');
    if (button) button.classList.toggle('is-dirty', isDirty);
    if (status) status.hidden = !isDirty;
}

function markSystemQuoteDirty() {
    if (_systemQuoteContext) setSystemQuoteDirty(true);
}

function getSystemQuoteBookingDateTime(booking, dateField, timeField) {
    const date = String(booking?.[dateField] || '').trim();
    const time = String(booking?.[timeField] || '').trim();
    if (!date || date === '—') return '';
    return `${date}T${time && time !== '—' ? time : '00:00'}`;
}

function getSystemQuoteVehicleType(booking) {
    const assignedType = document.getElementById('fpAssignedVehicle')?.selectedOptions?.[0]?.dataset.vehicleType;
    return String(assignedType || booking?.vehicleType || 'Sedan').trim();
}

function getSystemQuoteBookingArea(booking) {
    return String(
        booking?.bookingArea ||
        booking?.area ||
        booking?.region ||
        document.getElementById('fpArea')?.value ||
        ''
    ).trim();
}

function getSystemQuoteVehicleRate(booking, rates, days) {
    const selfDrive = Array.isArray(rates.selfDrive) ? rates.selfDrive : [];
    const vehicleType = normalizeRouteCompareText(getSystemQuoteVehicleType(booking));
    const durationTier = getSelfDriveDurationTierForDays(days);
    if (!durationTier) return null;

    const matchingRows = selfDrive.filter(row =>
        normalizeRouteCompareText(row.type || row.vehicleType) === vehicleType &&
        getSelfDriveDurationTier(row)?.id === durationTier.id
    );
    const bookingArea = normalizeRouteCompareText(getSystemQuoteBookingArea(booking));
    return matchingRows.find(row => normalizeRouteCompareText(row.area || row.region) === bookingArea) ||
        matchingRows.find(row => normalizeRouteCompareText(row.area || row.region || 'All Areas') === 'allareas') ||
        null;
}

function getSystemQuoteRateByType(rates, vehicleType) {
    const normalizedType = String(vehicleType || '').trim().toLowerCase();
    return (rates.overtimeRates || []).find(rate =>
        String(rate.vehicleType || '').trim().toLowerCase() === normalizedType
    ) || { hourlyRate: 0, fullDayAfterHours: null };
}

function getSystemQuoteDurationForValues(startValue, endValue) {
    if (!startValue || !endValue) return { valid: false, error: 'Booking start and end date/time are required.' };

    const start = new Date(startValue);
    const end = new Date(endValue);
    const totalMinutes = (end.getTime() - start.getTime()) / (60 * 1000);
    if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) {
        return { valid: false, error: 'Return date and time must be after pick-up.' };
    }

    const totalHours = totalMinutes / 60;
    const fullDays = Math.floor(totalMinutes / (24 * 60));
    const excessMinutes = fullDays > 0 ? totalMinutes - fullDays * 24 * 60 : 0;
    const normalizedOvertime = normalizeSelfDriveOvertime(
        Math.max(1, fullDays),
        roundSelfDriveOvertimeHours(excessMinutes)
    );
    return {
        valid: true,
        totalHours,
        durationDays: totalHours / 24,
        days: normalizedOvertime.days,
        overtimeHours: normalizedOvertime.overtimeHours,
        roundedOvertimeHours: normalizedOvertime.roundedOvertimeHours,
        fullDayCapApplied: normalizedOvertime.fullDayCapApplied
    };
}

function getSystemQuoteDuration() {
    return getSystemQuoteDurationForValues(
        document.getElementById('sqStartDateTime')?.value || '',
        document.getElementById('sqEndDateTime')?.value || ''
    );
}

function getBookingAddOnSelections(booking) {
    const raw = booking?.addOns ?? booking?.addons ?? booking?.selectedAddOns ?? [];
    const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const selected = new Set();
    entries.forEach(item => {
        const value = typeof item === 'string'
            ? item
            : item?.id || item?.label || item?.name || '';
        if (value) selected.add(String(value).trim().toLowerCase());
    });
    if (booking?.childSeat === true || Number(booking?.childSeat) > 0) selected.add('child seat');
    return selected;
}

function renderSystemQuoteAddOns(addOns, booking) {
    const container = document.getElementById('sqAddOnsList');
    if (!container) return;
    container.replaceChildren();
    if (!addOns.length) {
        const empty = document.createElement('p');
        empty.className = 'system-quote-note';
        empty.textContent = 'No add-ons are configured in Rates.';
        container.appendChild(empty);
        return;
    }

    const selected = getBookingAddOnSelections(booking);
    addOns.forEach(addOn => {
        const label = document.createElement('label');
        label.className = 'system-quote-addon';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = addOn.id || addOn.label;
        checkbox.checked = selected.has(String(addOn.id || '').toLowerCase()) ||
            selected.has(String(addOn.label || '').toLowerCase());
        checkbox.addEventListener('change', markSystemQuoteDirty);
        const name = document.createElement('span');
        name.textContent = addOn.label || 'Add-on';
        const price = document.createElement('strong');
        price.textContent = formatMoney(Number(addOn.rate) || 0);
        label.append(checkbox, name, price);
        container.appendChild(label);
    });
}

async function openSystemQuotation(refNum) {
    const booking = currentBookingsList.find(item => item.ref === refNum);
    if (!booking) {
        showNotificationToast('Booking reference data could not be found.', 'error');
        return;
    }
    if (!String(booking.rentalType || '').toLowerCase().replace(/[\s_-]/g, '').includes('selfdrive')) {
        showNotificationToast('In-System quotation is available for Self-Drive bookings. Use Manual for this booking.', 'warning');
        return;
    }

    try {
        const { response, data } = await requestWithFallback('/rates', { headers: getAuthHeaders() });
        if (!response.ok) throw new Error(data.error || `Unable to load rates: ${response.status}`);
        const rates = data.rates || {};
        rates.selfDrive = Array.isArray(rates.selfDrive) ? rates.selfDrive : [];
        rates.selfDriveDelivery = Array.isArray(rates.selfDriveDelivery) ? rates.selfDriveDelivery : [];
        rates.selfDriveReturn = Array.isArray(rates.selfDriveReturn) ? rates.selfDriveReturn : [];
        rates.selfDriveDiscountRules = Array.isArray(rates.selfDriveDiscountRules) ? rates.selfDriveDiscountRules : [];
        rates.overtimeRates = normalizeOvertimeRateConfigs(rates);
        normalizeSelfDriveTierRates(rates);
        rates.addOns = Array.isArray(rates.addOns) ? rates.addOns : [];

        const vehicleType = getSystemQuoteVehicleType(booking);
        const startDateTime = getSystemQuoteBookingDateTime(booking, 'pickup_date', 'pickup_time');
        const endDateTime = getSystemQuoteBookingDateTime(booking, 'return_date', 'return_time');
        const duration = getSystemQuoteDurationForValues(startDateTime, endDateTime);
        if (!duration.valid) throw new Error(duration.error);
        const vehicleRate = getSystemQuoteVehicleRate(booking, rates, duration.days);
        const durationTier = getSelfDriveDurationTierForDays(duration.days);
        if (!vehicleRate) {
            const area = getSystemQuoteBookingArea(booking);
            throw new Error(`No Self-Drive rate is configured for ${vehicleType}, ${durationTier?.label || 'this duration tier'}${area ? ` in ${area}` : ''}. Add a matching area rate or an All Areas rate.`);
        }

        const overtimeSettings = getSystemQuoteRateByType(rates, vehicleType);
        const overtimeRate = {
            ...overtimeSettings,
            hourlyRate: Number(vehicleRate.overtimeRate) || 0
        };
        const pickup = String(booking.pickup_address || '').trim();
        const returnLocation = String(booking.return_address || '').trim();
        const delivery = rates.selfDriveDelivery.find(row => String(row.location || '').trim() === pickup);
        const returnFee = rates.selfDriveReturn.find(row => String(row.location || '').trim() === returnLocation);

        _systemQuoteContext = { booking, rates, vehicleRate, overtimeRate, vehicleType };
        setSystemQuoteDirty(false);
        currentQuotingRef = booking.ref;
        document.getElementById('systemQuoteBookingRef').textContent = booking.ref;
        document.getElementById('sqVehicleType').value = vehicleType;
        document.getElementById('sqStartDateTime').value = startDateTime;
        document.getElementById('sqEndDateTime').value = endDateTime;
        document.getElementById('sqSystemBaseRate').value = Number(vehicleRate.dailyRate) || 0;
        document.getElementById('sqSystemOvertimeRate').value = Number(overtimeRate.hourlyRate) || 0;
        document.getElementById('sqCustomBaseRate').value = Number(vehicleRate.dailyRate) || 0;
        document.getElementById('sqCustomOvertimeRate').value = Number(overtimeRate.hourlyRate) || 0;
        document.getElementById('sqUseCustomRate').checked = false;
        document.getElementById('sqCustomDiscountEnabled').checked = false;
        document.getElementById('sqCustomDiscount').value = '';
        document.getElementById('sqDeliveryFee').value = Number(delivery?.rate) || 0;
        document.getElementById('sqReturnFee').value = Number(returnFee?.rate) || 0;
        document.getElementById('sqSecurityDeposit').value = '0';
        document.getElementById('sqRatesNotice').textContent =
            `Overtime rounds to whole hours (30 minutes or less rounds down; 31 or more rounds up). At 16 overtime hours, it converts to one full day.${overtimeRate.fullDayAfterHours ? ` This vehicle also converts overtime to a full day at ${overtimeRate.fullDayAfterHours} hours.` : ''}`;
        document.getElementById('sqQuoteError').hidden = true;
        renderSystemQuoteAddOns(rates.addOns, booking);
        toggleSystemQuoteOverride('rate');
        toggleSystemQuoteOverride('discount');

        document.getElementById('mainDashboardView').style.display = 'none';
        document.getElementById('fullPageDetailsView').style.display = 'none';
        const manualQuoteDrawer = document.getElementById('quickQuoteDrawer');
        manualQuoteDrawer.style.display = 'none';
        manualQuoteDrawer.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('quick-quote-open');
        document.getElementById('systemQuotationView').style.display = 'block';
        window.scrollTo({ top: 0, behavior: 'auto' });
        recalculateSystemQuote();
    } catch (error) {
        console.error('Unable to open system quotation:', error);
        showNotificationToast(error.message || 'Could not open the system quotation.', 'error');
    }
}

function toggleSystemQuoteOverride(type, markDirty = false) {
    if (type === 'rate') {
        const enabled = document.getElementById('sqUseCustomRate')?.checked === true;
        ['sqCustomBaseRate', 'sqCustomOvertimeRate'].forEach(id => {
            const input = document.getElementById(id);
            if (input) input.disabled = !enabled;
        });
    } else if (type === 'discount') {
        const enabled = document.getElementById('sqCustomDiscountEnabled')?.checked === true;
        const input = document.getElementById('sqCustomDiscount');
        if (input) input.disabled = !enabled;
    }
    if (markDirty) markSystemQuoteDirty();
}

function recalculateSystemQuote(showValidation = false) {
    if (!_systemQuoteContext) return false;
    const duration = getSystemQuoteDuration();
    const errorElement = document.getElementById('sqQuoteError');
    if (!duration.valid) {
        errorElement.textContent = duration.error;
        errorElement.hidden = false;
        if (showValidation) showNotificationToast(duration.error, 'error');
        return false;
    }

    const vehicleRate = getSystemQuoteVehicleRate(
        _systemQuoteContext.booking,
        _systemQuoteContext.rates,
        duration.days
    );
    if (!vehicleRate) {
        const tier = getSelfDriveDurationTierForDays(duration.days);
        const area = getSystemQuoteBookingArea(_systemQuoteContext.booking);
        const message = `No Self-Drive rate is configured for ${_systemQuoteContext.vehicleType}, ${tier?.label || 'this duration tier'}${area ? ` in ${area}` : ''}. Add a matching area rate or an All Areas rate.`;
        errorElement.textContent = message;
        errorElement.hidden = false;
        if (showValidation) showNotificationToast(message, 'error');
        return false;
    }

    _systemQuoteContext.vehicleRate = vehicleRate;
    _systemQuoteContext.overtimeRate.hourlyRate = Number(vehicleRate.overtimeRate) || 0;
    document.getElementById('sqSystemBaseRate').value = Number(vehicleRate.dailyRate) || 0;
    document.getElementById('sqSystemOvertimeRate').value = Number(vehicleRate.overtimeRate) || 0;

    const useCustomRate = document.getElementById('sqUseCustomRate').checked;
    const dailyRate = Math.max(0, Number(document.getElementById(useCustomRate ? 'sqCustomBaseRate' : 'sqSystemBaseRate').value) || 0);
    const hourlyRate = Math.max(0, Number(document.getElementById(useCustomRate ? 'sqCustomOvertimeRate' : 'sqSystemOvertimeRate').value) || 0);
    const overtimeRule = _systemQuoteContext.overtimeRate;
    const conversionHours = Number(overtimeRule.fullDayAfterHours) || 0;
    const convertedToFullDay = duration.overtimeHours > 0 && conversionHours > 0 && duration.overtimeHours >= conversionHours;
    const rentalRate = dailyRate * duration.days;
    const overtimeTotal = convertedToFullDay ? dailyRate : hourlyRate * duration.overtimeHours;
    const addOns = Array.from(document.querySelectorAll('#sqAddOnsList input[type="checkbox"]:checked'))
        .map(input => _systemQuoteContext.rates.addOns.find(addOn => String(addOn.id || addOn.label) === input.value))
        .filter(Boolean)
        .map(addOn => ({ id: addOn.id || '', label: addOn.label || 'Add-on', rate: Number(addOn.rate) || 0 }));
    const addOnsTotal = addOns.reduce((total, addOn) => total + addOn.rate, 0);
    const deliveryFee = Math.max(0, Number(document.getElementById('sqDeliveryFee').value) || 0);
    const returnFee = Math.max(0, Number(document.getElementById('sqReturnFee').value) || 0);
    const totalAmount = rentalRate + overtimeTotal + addOnsTotal + deliveryFee + returnFee;
    const customDiscountEnabled = document.getElementById('sqCustomDiscountEnabled').checked;
    const discountAmount = Math.min(
        rentalRate,
        customDiscountEnabled
            ? Math.max(0, Number(document.getElementById('sqCustomDiscount').value) || 0)
            : 0
    );
    if (!customDiscountEnabled) document.getElementById('sqCustomDiscount').value = '';
    const totalDue = Math.max(0, totalAmount - discountAmount);
    const deposit = Math.max(0, Number(document.getElementById('sqSecurityDeposit').value) || 0);
    const money = value => formatMoney(value);

    document.getElementById('sqComputedDuration').textContent = `${duration.durationDays.toFixed(2)} days`;
    document.getElementById('sqDurationBreakdown').textContent =
        duration.fullDayCapApplied
            ? `${duration.days} days (includes +1 day for ${duration.roundedOvertimeHours} hrs OT)`
            : `${duration.days} ${duration.days === 1 ? 'day' : 'days'}${duration.overtimeHours ? ` + ${duration.overtimeHours} hrs OT` : ''}`;
    const durationTier = getSelfDriveDurationTierForDays(duration.days);
    const rateArea = String(vehicleRate.area || vehicleRate.region || 'All Areas').trim();
    document.getElementById('sqAppliedRate').textContent =
        `Applied rate: ${_systemQuoteContext.vehicleType} · ${durationTier?.label || 'tier'} · ${rateArea}`;
    document.getElementById('sqRentalRateTotal').textContent = money(rentalRate);
    document.getElementById('sqOvertimeTotal').textContent = duration.fullDayCapApplied
        ? `${money(overtimeTotal)} (converted to +1 rental day)`
        : convertedToFullDay
            ? `${money(overtimeTotal)} (full-day conversion)`
            : money(overtimeTotal);
    document.getElementById('sqAddOnsTotal').textContent = money(addOnsTotal);
    document.getElementById('sqLocationFeesTotal').textContent = money(deliveryFee + returnFee);
    document.getElementById('sqTotalAmount').textContent = money(totalAmount);
    document.getElementById('sqLessDiscount').textContent = `−${money(discountAmount)}`;
    document.getElementById('sqTotalDue').textContent = money(totalDue);
    document.getElementById('sqDepositSummary').textContent = money(deposit);
    document.getElementById('sqQuotedAmount').value = totalDue.toFixed(2);
    errorElement.hidden = true;

    _systemQuoteContext.calculation = {
        duration,
        dailyRate,
        hourlyRate,
        convertedToFullDay,
        conversionHours,
        rentalRate,
        overtimeTotal,
        addOns,
        addOnsTotal,
        deliveryFee,
        returnFee,
        totalAmount,
        discountAmount,
        totalDue,
        deposit
    };
    setSystemQuoteDirty(false);
    return true;
}

function getSystemQuotePdfBreakdown(calculation) {
    return {
        unitBase: calculation.dailyRate,
        days: calculation.duration.days,
        overtime: calculation.hourlyRate,
        selfOtHours: calculation.duration.overtimeHours,
        overtimeFee: calculation.overtimeTotal,
        overtimeConvertedToFullDay: calculation.convertedToFullDay,
        delivery: calculation.deliveryFee,
        return: calculation.returnFee,
        discount: calculation.discountAmount,
        childSeat: 0,
        addOns: calculation.addOns,
        addOnsTotal: calculation.addOnsTotal,
        securityDeposit: calculation.deposit
    };
}

function cancelSystemQuotation() {
    document.getElementById('systemQuotationView').style.display = 'none';
    document.getElementById('fullPageDetailsView').style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.getElementById('dynamicQuickQuoteBtn')?.focus({ preventScroll: true });
}

async function submitSystemQuotation() {
    if (!ensureAuth()) return;
    if (_systemQuoteDirty) {
        const message = 'You have unsaved quote changes. Click Recalculate before submitting.';
        const errorElement = document.getElementById('sqQuoteError');
        errorElement.textContent = message;
        errorElement.hidden = false;
        showNotificationToast(message, 'warning');
        return;
    }
    if (!currentQuotingRef || !_systemQuoteContext) {
        showNotificationToast('No booking reference found.', 'error');
        return;
    }
    if (!_systemQuoteContext.calculation) {
        showNotificationToast('Recalculate the quotation before submitting.', 'error');
        return;
    }

    const { booking, vehicleType, vehicleRate, calculation } = _systemQuoteContext;
    const startValue = document.getElementById('sqStartDateTime').value;
    const endValue = document.getElementById('sqEndDateTime').value;
    const start = startValue.split('T');
    const end = endValue.split('T');
    const breakdownDetails = getSystemQuotePdfBreakdown(calculation);
    const systemQuotation = {
        version: 1,
        rentalType: 'self-drive',
        vehicleType,
        durationTier: getSelfDriveDurationTier(vehicleRate)?.label || '',
        rateArea: vehicleRate.area || vehicleRate.region || SELF_DRIVE_DEFAULT_AREA,
        startDateTime: startValue,
        endDateTime: endValue,
        durationDays: calculation.duration.durationDays,
        billableDays: calculation.duration.days,
        overtimeHours: calculation.duration.overtimeHours,
        roundedOvertimeHoursBeforeFullDayCap: calculation.duration.roundedOvertimeHours,
        overtimeFullDayCapApplied: calculation.duration.fullDayCapApplied,
        overtimeConvertedToFullDay: calculation.convertedToFullDay,
        overtimeConversionThresholdHours: calculation.conversionHours || null,
        systemDailyRate: Number(document.getElementById('sqSystemBaseRate').value) || 0,
        systemOvertimeRate: Number(document.getElementById('sqSystemOvertimeRate').value) || 0,
        usedCustomRate: document.getElementById('sqUseCustomRate').checked,
        usedCustomDiscount: document.getElementById('sqCustomDiscountEnabled').checked,
        deliveryFee: calculation.deliveryFee,
        returnFee: calculation.returnFee,
        addOns: calculation.addOns,
        addOnsTotal: calculation.addOnsTotal,
        discount: calculation.discountAmount,
        totalAmount: calculation.totalAmount,
        totalAmountDue: calculation.totalDue,
        securityDeposit: calculation.deposit,
        vatApplied: false
    };
    const quoteData = {
        rentalType: 'self-drive',
        quantity: 1,
        vehicleType,
        serviceOption: 'Self-Drive',
        pickDate: start[0],
        pickTime: start[1] || '',
        returnDate: end[0],
        returnTime: end[1] || '',
        pickupAddress: booking.pickup_address || '—',
        returnAddress: booking.return_address || '—',
        pickupLocationAddress: booking.pickup_location_address || '',
        returnLocationAddress: booking.return_location_address || '',
        pickupFlightNumber: booking.pickup_flight_number || '',
        returnFlightNumber: booking.return_flight_number || '',
        itinerary: booking.itinerary || '',
        breakdownDetails,
        inclusionsList: [],
        exclusionsList: [],
        systemQuotation
    };

    try {
        const response = await fetch(`${API_URL}/quotes`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({
                bookingRef: currentQuotingRef,
                totalAmount: formatMoney(calculation.totalDue),
                rentalType: 'self-drive',
                quoteData
            })
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
            throw new Error(result.error || 'Unable to save the system quotation.');
        }

        const quote = result.quote || {};
        document.getElementById('fpStatus').value = 'Quoted';
        document.getElementById('savedQuoteAmount').textContent = quote.totalAmount || formatMoney(calculation.totalDue);
        document.getElementById('savedQuoteDate').textContent = new Date(quote.savedAt || Date.now()).toLocaleString();
        document.getElementById('savedQuoteSection').style.display = 'block';
        _systemQuoteContext.booking.status = 'Quoted';
        await fetchStatusCounts();
        await fetchBookings();
        updateQuickQuoteButtonVisibility('Quoted');
        cancelSystemQuotation();
        showNotificationToast('System quotation saved and booking status updated to Quoted.');
    } catch (error) {
        console.error('Unable to submit system quotation:', error);
        const errorElement = document.getElementById('sqQuoteError');
        errorElement.textContent = error.message || 'Unable to save the system quotation.';
        errorElement.hidden = false;
        showNotificationToast(errorElement.textContent, 'error');
    }
}

// ========================================================
// NOTIFICATION TOAST FUNCTION
// ========================================================
function showNotificationToast(message, type = "success") {
    // Create toast container if it doesn't exist
    let toastContainer = document.getElementById("notificationToastContainer");
    if (!toastContainer) {
        toastContainer = document.createElement("div");
        toastContainer.id = "notificationToastContainer";
        toastContainer.style.position = "fixed";
        toastContainer.style.top = "20px";
        toastContainer.style.right = "20px";
        toastContainer.style.zIndex = "9999";
        toastContainer.style.display = "flex";
        toastContainer.style.flexDirection = "column";
        toastContainer.style.gap = "10px";
        document.body.appendChild(toastContainer);
    }

    // Create toast element
    const toast = document.createElement("div");
    toast.style.padding = "15px 20px";
    toast.style.borderRadius = "4px";
    toast.style.color = "white";
    toast.style.fontWeight = "bold";
    toast.style.minWidth = "300px";
    toast.style.boxShadow = "0 4px 12px rgba(0,0,0,0.15)";
    toast.style.animation = "slideInRight 0.3s ease-out";
    
    if (type === "success") {
        toast.style.backgroundColor = "#16A34A";
        toast.innerHTML = `<i class="fa-solid fa-check-circle"></i> ${message}`;
    } else if (type === "error") {
        toast.style.backgroundColor = "#DC2626";
        toast.innerHTML = `<i class="fa-solid fa-exclamation-circle"></i> ${message}`;
    } else if (type === "warning") {
        toast.style.backgroundColor = "#EA8C55";
        toast.innerHTML = `<i class="fa-solid fa-warning"></i> ${message}`;
    }

    toastContainer.appendChild(toast);

    // Remove after 4 seconds
    setTimeout(() => {
        toast.style.animation = "slideOutRight 0.3s ease-out";
        setTimeout(() => {
            toastContainer.removeChild(toast);
        }, 300);
    }, 4000);
}

// Add animation styles if not present
if (!document.getElementById("toastAnimationStyles")) {
    const style = document.createElement("style");
    style.id = "toastAnimationStyles";
    style.textContent = `
        @keyframes slideInRight {
            from {
                transform: translateX(400px);
                opacity: 0;
            }
            to {
                transform: translateX(0);
                opacity: 1;
            }
        }
        @keyframes slideOutRight {
            from {
                transform: translateX(0);
                opacity: 1;
            }
            to {
                transform: translateX(400px);
                opacity: 0;
            }
        }
    `;
    document.head.appendChild(style);
}

function closeQuoteDrawer() {
    const drawer = document.getElementById("quickQuoteDrawer");
    if (drawer) {
        drawer.style.display = "none";
        drawer.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('quick-quote-open');
    const qqBtn = document.getElementById("dynamicQuickQuoteBtn");
    qqBtn?.focus({ preventScroll: true });
}

function roundSelfDriveOvertimeHours(excessMinutes) {
    const minutes = Math.max(0, Number(excessMinutes) || 0);
    const fullHours = Math.floor(minutes / 60);
    const remainingMinutes = minutes - fullHours * 60;
    return fullHours + (remainingMinutes > 30 ? 1 : 0);
}

function normalizeSelfDriveOvertime(days, overtimeHours) {
    let billableDays = Math.max(1, Number(days) || 1);
    const hours = Math.max(0, Number(overtimeHours) || 0);
    const wholeHours = roundSelfDriveOvertimeHours(hours * 60);
    const fullDayCapApplied = wholeHours >= 16;
    if (fullDayCapApplied) billableDays += 1;
    return {
        days: billableDays,
        overtimeHours: fullDayCapApplied ? 0 : wholeHours,
        fullDayCapApplied,
        roundedOvertimeHours: wholeHours
    };
}


function calculateTotalQuote() {
    let subtotal = 0;
    
    // Get the rental type from the form value (not from potentially stale currentQuotingType)
    const formRentalType = document.getElementById("fpRentalType").value || "with-driver";

    if (formRentalType === "with-driver") {
        const dist = parseFloat(document.getElementById("qqDistance").value) || 0;
        const price = parseFloat(document.getElementById("qqFuelPrice").value) || 0;
        const cons = parseFloat(document.getElementById("qqConsumption").value) || 1;
        
        const fuelCost = (dist / cons) * price;
        const fuelCostEl = document.getElementById("qqFuelCost");
        if (fuelCostEl) fuelCostEl.value = formatMoney(fuelCost);

        const baseRate = parseFloat(document.getElementById("qqUnitBase").value) || 0;
        const driverDays = parseFloat(document.getElementById("qqDriverDays").value) || 1;
        const baseTotalCost = baseRate * driverDays;

        const otRate = parseFloat(document.getElementById("qqOvertime").value) || 0;
        const otHours = parseFloat(document.getElementById("qqDriverOtHours").value) || 0;
        const overtimeTotalCost = otRate * otHours;

        const tolls = parseFloat(document.getElementById("qqTollFees").value) || 0;
        const parking = parseFloat(document.getElementById("qqParkingFees").value) || 0;
        const driver = parseFloat(document.getElementById("qqDriverFee").value) || 0;
        const meals = parseFloat(document.getElementById("qqMeals").value) || 0;
        const lodging = parseFloat(document.getElementById("qqLodging").value) || 0;
        const misc = parseFloat(document.getElementById("qqMisc").value) || 0;

        subtotal = fuelCost + baseTotalCost + overtimeTotalCost + tolls + parking + driver + meals + lodging + misc;
    } else {
        const sBaseRate = parseFloat(document.getElementById("qqSelfUnitBase").value) || 0;
        const daysInput = document.getElementById("qqSelfDays");
        const overtimeHoursInput = document.getElementById("qqSelfOtHours");
        const rawDays = parseFloat(daysInput.value) || 1;
        const rawOvertimeHours = parseFloat(overtimeHoursInput.value) || 0;
        const normalizedOvertime = normalizeSelfDriveOvertime(rawDays, rawOvertimeHours);
        const sDays = normalizedOvertime.days;
        const sOtHours = normalizedOvertime.overtimeHours;
        if (normalizedOvertime.fullDayCapApplied) daysInput.value = sDays;
        overtimeHoursInput.value = sOtHours;
        const selfBaseTotal = sBaseRate * sDays;

        const sOtRate = parseFloat(document.getElementById("qqSelfOvertime").value) || 0;
        const selfOvertimeTotal = sOtRate * sOtHours;

        const sDel = parseFloat(document.getElementById("qqSelfDelivery").value) || 0;
        const sRet = parseFloat(document.getElementById("qqSelfReturn").value) || 0;
        const sDiscount = Math.min(selfBaseTotal, Math.max(0, parseFloat(document.getElementById("qqSelfDiscount").value) || 0));
        const sChild = parseFloat(document.getElementById("qqSelfChildSeat").value) || 0;

        subtotal = selfBaseTotal + selfOvertimeTotal + sDel + sRet + sChild - sDiscount;
    }

    const qty = parseInt(document.getElementById("qqQuantity").value) || 1;
    const finalTotal = subtotal * qty;

    const totalEl = document.getElementById("lblTotal");
    if (totalEl) totalEl.innerText = formatMoney(finalTotal);
}

// ========================================================
// COLLECT COMPLETE QUOTE DATA (BREAKDOWN + INCLUSIONS + EXCLUSIONS)
// ========================================================
function collectCompleteQuoteData() {
    const rentalType = document.getElementById("fpRentalType").value;
    const quantity = parseInt(document.getElementById("qqQuantity").value) || 1;
    
    const completeData = {
        rentalType: rentalType,
        quantity: quantity,
        breakdownDetails: {},
        inclusionsList: [],
        exclusionsList: []
    };
    
    // Collect breakdown details based on rental type
    if (rentalType === "with-driver") {
        completeData.breakdownDetails = {
            distance: parseFloat(document.getElementById("qqDistance").value) || 0,
            fuelPrice: parseFloat(document.getElementById("qqFuelPrice").value) || 0,
            consumption: parseFloat(document.getElementById("qqConsumption").value) || 1,
            unitBase: parseFloat(document.getElementById("qqUnitBase").value) || 0,
            driverDays: parseFloat(document.getElementById("qqDriverDays").value) || 1,
            overtime: parseFloat(document.getElementById("qqOvertime").value) || 0,
            driverOtHours: parseFloat(document.getElementById("qqDriverOtHours").value) || 0,
            tollFees: parseFloat(document.getElementById("qqTollFees").value) || 0,
            parkingFees: parseFloat(document.getElementById("qqParkingFees").value) || 0,
            driverFee: parseFloat(document.getElementById("qqDriverFee").value) || 0,
            meals: parseFloat(document.getElementById("qqMeals").value) || 0,
            lodging: parseFloat(document.getElementById("qqLodging").value) || 0,
            misc: parseFloat(document.getElementById("qqMisc").value) || 0
        };
        
        // Collect inclusions and exclusions from table
        const rows = document.querySelectorAll("#incExcTableBody tr");
        rows.forEach(row => {
            const itemLabel = row.querySelector(".inc-check").getAttribute("data-item");
            const isIncluded = row.querySelector(".inc-check").checked;
            const isExcluded = row.querySelector(".exc-check").checked;
            
            if (isIncluded) {
                completeData.inclusionsList.push(itemLabel);
            } else if (isExcluded) {
                completeData.exclusionsList.push(itemLabel);
            }
        });
    } else {
        completeData.breakdownDetails = {
            unitBase: parseFloat(document.getElementById("qqSelfUnitBase").value) || 0,
            days: parseFloat(document.getElementById("qqSelfDays").value) || 1,
            overtime: parseFloat(document.getElementById("qqSelfOvertime").value) || 0,
            selfOtHours: parseFloat(document.getElementById("qqSelfOtHours").value) || 0,
            delivery: parseFloat(document.getElementById("qqSelfDelivery").value) || 0,
            return: parseFloat(document.getElementById("qqSelfReturn").value) || 0,
            discount: Math.min(
                (parseFloat(document.getElementById("qqSelfUnitBase").value) || 0) *
                    (parseFloat(document.getElementById("qqSelfDays").value) || 1),
                Math.max(0, parseFloat(document.getElementById("qqSelfDiscount").value) || 0)
            ),
            childSeat: parseFloat(document.getElementById("qqSelfChildSeat").value) || 0
        };
    }
    
    return completeData;
}


// ========================================================
// SEND QUOTATION EMAIL FUNCTION
// ========================================================
async function sendQuotationEmail() {
    if (!ensureAuth()) return false;
    if (!currentQuotingRef) {
        showNotificationToast("No booking reference found", "error");
        return false;
    }
    
    try {
        const clientEmail = document.getElementById("fpEmail")?.value;
        const clientName = document.getElementById("fpName")?.value;
        
        if (!clientEmail) {
            showNotificationToast("Client email address not found", "error");
            return false;
        }
        
        showNotificationToast("Sending quotation email...", "warning");
        
        // Fetch the quote data to include in email
        const quoteResponse = await fetch(`${API_URL}/quotes/${currentQuotingRef}`, {
            method: 'GET',
            headers: getAuthHeaders()
        });
        
        let quoteData = null;
        if (quoteResponse.ok) {
            const quoteResult = await quoteResponse.json();
            if (quoteResult.success && quoteResult.quote) {
                quoteData = quoteResult.quote;
            }
        }
        
        // Send email via API
        const emailResponse = await fetch(`${API_URL}/send-quotation-email`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({
                bookingRef: currentQuotingRef,
                clientEmail: clientEmail,
                clientName: clientName,
                quoteData: quoteData
            })
        });
        
        const emailResult = await emailResponse.json();
        
        if (emailResponse.ok && emailResult.success) {
            if (DEBUG) console.log("✅ Email sent successfully!");
            showNotificationToast(`Quotation email sent to ${clientEmail} successfully! ✓`, "success");
            await fetchBookings();
            return true;
        } else {
            const errorMessage = emailResult?.error || "Failed to send email. Please try again.";
            showNotificationToast(errorMessage, "warning");
            return false;
        }
    } catch (error) {
        console.error("Error sending email:", error);
        showNotificationToast("Failed to send email: " + error.message, "error");
        return false;
    }
}

// ========================================================
// SAVE QUOTE FUNCTION
// ========================================================
async function saveQuoteToServer(showNotification = true, keepViewOpen = false) {
    if (!ensureAuth()) return false;
    
    if (!currentQuotingRef) {
        if (showNotification) alert("No booking reference found");
        return false;
    }

    calculateTotalQuote();
    const totalAmount = document.getElementById("lblTotal").innerText || "₱0.00";
    const rentalType = document.getElementById("fpRentalType").value;

    // Collect complete quote data including breakdown, inclusions, exclusions
    const completeQuoteData = collectCompleteQuoteData();
    
    const quoteData = {
        vehicleType: document.getElementById("fpVehicleType").value,
        serviceOption: document.getElementById("fpServiceOption")?.value || "—",
        pickDate: document.getElementById("fpPickDate").value,
        pickTime: document.getElementById("fpPickTime").value,
        returnDate: document.getElementById("fpReturnDate").value,
        returnTime: document.getElementById("fpReturnTime").value,
        pickupAddress: getBookingLocationValue('pickup') || "—",
        pickupLocationAddress: document.getElementById("fpPickLocationAddr")?.value || "",
        pickupFlightNumber: document.getElementById("fpPickFlightNumber")?.value || "",
        returnAddress: getBookingLocationValue('return') || "—",
        returnLocationAddress: document.getElementById("fpReturnLocationAddr")?.value || "",
        returnFlightNumber: document.getElementById("fpReturnFlightNumber")?.value || "",
        itinerary: document.getElementById("fpDetails")?.value || "",
        ...completeQuoteData  // Include rentalType, quantity, breakdownDetails, inclusionsList, exclusionsList
    };

    try {
        const response = await fetch(`${API_URL}/quotes`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({
                bookingRef: currentQuotingRef,
                totalAmount,
                rentalType,
                quoteData
            })
        });

        const result = await response.json();
        if (response.ok && result.success) {
            const quote = result.quote || { totalAmount, savedAt: new Date().toISOString() };
            const savedQuoteSection = document.getElementById("savedQuoteSection");
            const savedQuoteAmount = document.getElementById("savedQuoteAmount");
            const savedQuoteDate = document.getElementById("savedQuoteDate");

            // Update booking status to "Quoted" in backend
            try {
                const statusUpdateResponse = await fetch(`${API_URL}/bookings/${currentQuotingRef}`, {
                    method: 'PUT',
                    headers: getAuthHeaders(),
                    body: JSON.stringify({ status: 'Quoted' })
                });
                
                if (statusUpdateResponse.ok) {
                    document.getElementById("fpStatus").value = "Quoted";
                }
            } catch (statusError) {
                console.error("Error updating status:", statusError);
            }

            if (savedQuoteSection && savedQuoteAmount && savedQuoteDate) {
                savedQuoteAmount.innerText = quote.totalAmount || totalAmount;
                savedQuoteDate.innerText = new Date(quote.savedAt).toLocaleString('en-US', {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true
                });
                savedQuoteSection.style.display = "block";
            }

            if (showNotification) {
                showNotificationToast("Quote saved successfully!");
            }
            await fetchStatusCounts();
            await fetchBookings();
            return true;
        } else {
            if (showNotification) {
                showNotificationToast("Failed to save quote: " + (result.error || "Server error"), "error");
            }
            return false;
        }
    } catch (error) {
        console.error("Error saving quote:", error);
        if (showNotification) {
            showNotificationToast("Error connecting to server", "error");
        }
        return false;
    }
}

// Function to handle status change - saves to backend and clears quote if needed
async function handleStatusChange() {
    const status = document.getElementById("fpStatus").value;
    const bookingRef = document.getElementById("fpEditRef").value || currentQuotingRef;
    
    if (!bookingRef) {
        alert("No booking reference found");
        return;
    }

    currentQuotingRef = bookingRef;

    const booking = currentBookingsList.find(item => item.ref === bookingRef);
    const previousStatus = booking?.status || "Open";

    if (status === "Quoted") {
        try {
            if (!(await hasSavedQuote(bookingRef))) {
                document.getElementById("fpStatus").value = previousStatus;
                updateQuickQuoteButtonVisibility(previousStatus);
                showMissingSavedQuoteNotice();
                showNotificationToast("Create and save the quotation with Quick Cost Quote before marking this booking Quoted.", "warning");
                openQuickQuote(bookingRef);
                return;
            }
        } catch (error) {
            console.error("Error verifying saved quote before status change:", error);
            document.getElementById("fpStatus").value = previousStatus;
            updateQuickQuoteButtonVisibility(previousStatus);
            showNotificationToast("Could not verify the saved quotation. Status was not changed.", "error");
            return;
        }
    }
    
    try {
        // First, save the status change to the backend
        const updateResponse = await fetch(`${API_URL}/bookings/${bookingRef}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify({ status: status })
        });
        
        const updateResult = await updateResponse.json();
        if (!updateResponse.ok || !updateResult.success) {
            document.getElementById("fpStatus").value = previousStatus;
            updateQuickQuoteButtonVisibility(previousStatus);
            showNotificationToast("Failed to update booking status", "error");
            return;
        }

        updateQuickQuoteButtonVisibility(status);
        
        // If status changed to "Open", delete the saved quote
        if (status === "Open") {
            try {
                await fetch(`${API_URL}/quotes/${bookingRef}`, {
                    method: 'DELETE',
                    headers: getAuthHeaders()
                });
                const savedQuoteSection = document.getElementById("savedQuoteSection");
                const savedQuoteAmount = document.getElementById("savedQuoteAmount");
                const savedQuoteDate = document.getElementById("savedQuoteDate");
                if (savedQuoteSection) savedQuoteSection.style.display = "none";
                const missingSavedQuoteNotice = document.getElementById("missingSavedQuoteNotice");
                if (missingSavedQuoteNotice) missingSavedQuoteNotice.style.display = "none";
                if (savedQuoteAmount) savedQuoteAmount.innerText = "₱0.00";
                if (savedQuoteDate) savedQuoteDate.innerText = "—";
                if (DEBUG) console.log("Quote cleared for reopened booking");
            } catch (error) {
                console.error("Error clearing quote:", error);
            }
        }
        
        showNotificationToast(`Status updated to '${status}'`);
        await fetchBookings();
    } catch (error) {
        console.error("Error updating status:", error);
        document.getElementById("fpStatus").value = previousStatus;
        updateQuickQuoteButtonVisibility(previousStatus);
        showNotificationToast("Error updating status", "error");
    }
}

// ========================================================
// RETRIEVE SAVED QUOTE FUNCTION
// ========================================================
async function getQuoteFromServer() {
    if (!currentQuotingRef) return null;

    try {
        const response = await fetch(`${API_URL}/quotes/${currentQuotingRef}`, {
            method: 'GET',
            headers: getAuthHeaders()
        });

        const result = await response.json();
        if (response.ok && result.success) {
            return result.quote;
        }
        return null;
    } catch (error) {
        console.error("Error retrieving quote:", error);
        return null;
    }
}

// ========================================================
// 10. DYNAMIC PDF GENERATOR ENGINE (MAYON CAR RENTAL FORMAT)
// ========================================================
async function executeQuoteAction(actionType) {
    if (actionType === 'save-only') {
        // For save-only, don't refresh the whole page, just save and show notification
        await saveQuoteToServer(true, true);
        return;
    }
    
    if (actionType === 'save-quote') {
        // For save-quote (send email), refresh the page after
        await saveQuoteToServer(true, false);
        return;
    }
    
    if (actionType === 'send-save') {
        if (DEBUG) console.log("Saving quote and sending email to", document.getElementById("fpEmail")?.value);
        
        if (!currentQuotingRef) {
            showNotificationToast("No booking opened. Please select a booking first.", "error");
            return;
        }
        
        // Save quote and send email to client
        const saved = await saveQuoteToServer(false, true);
        if (saved) {
            await sendQuotationEmail();
        }
        return;
    }
    
    if (actionType === 'download-pdf') {
        try {
            const isSystemQuoteVisible = document.getElementById('systemQuotationView')?.style.display === 'block';
            if (isSystemQuoteVisible && _systemQuoteDirty) {
                showNotificationToast('You have unsaved quote changes. Click Recalculate before downloading the PDF.', 'warning');
                return;
            }
            if (DEBUG) console.log("Starting PDF generation...");
            const refNum = currentQuotingRef || document.getElementById("fpRef")?.innerText || "QUOTE-TEMP";
            if (DEBUG) console.log("Reference Number:", refNum);
            
            // First, try to fetch saved quote data from server
            let savedQuoteData = null;
            let savedQuoteTotalAmount = '';
            try {
                const quoteResponse = await fetch(`${API_URL}/quotes/${refNum}`, {
                    method: 'GET',
                    headers: getAuthHeaders()
                });
                if (quoteResponse.ok) {
                    const quoteResult = await quoteResponse.json();
                    if (quoteResult.success && quoteResult.quote && quoteResult.quote.quoteData) {
                        savedQuoteData = quoteResult.quote.quoteData;
                        savedQuoteTotalAmount = quoteResult.quote.totalAmount || '';
                        if (DEBUG) console.log("Loaded saved quote data from server:", savedQuoteData);
                    }
                }
            } catch (fetchError) {
                console.warn("Could not fetch saved quote data:", fetchError);
            }

            if (isSystemQuoteVisible && _systemQuoteContext) {
                if (!_systemQuoteContext.calculation) {
                    showNotificationToast('Recalculate the quotation before downloading the PDF.', 'error');
                    return;
                }
                savedQuoteData = {
                    ...(savedQuoteData || {}),
                    breakdownDetails: getSystemQuotePdfBreakdown(_systemQuoteContext.calculation),
                    inclusionsList: [],
                    exclusionsList: []
                };
                savedQuoteTotalAmount = formatMoney(_systemQuoteContext.calculation.totalDue);
            }
            
            const clientName = document.getElementById("fpName")?.value || "—";
            const contactNo = document.getElementById("fpContact")?.value || "—";
            const emailAddr = document.getElementById("fpEmail")?.value || "—";
            
            const rentalTypeRaw = document.getElementById("fpRentalType")?.value || "with-driver";
            const rentalTypeDisplay = rentalTypeRaw === "with-driver" ? "With Driver" : "Self-Drive Rental";
            
            const vehicleType = document.getElementById("fpVehicleType")?.value || "—";
            const serviceOption = document.getElementById("fpServiceOption")?.value || "—";
            
            const rawPickDate = document.getElementById("fpPickDate")?.value || "";
            const rawPickTime = document.getElementById("fpPickTime")?.value || "";
            const rawRetDate = document.getElementById("fpReturnDate")?.value || "";
            const rawRetTime = document.getElementById("fpReturnTime")?.value || "";
            const pickupAddr = getBookingLocationValue('pickup') || "—";
            const returnAddr = getBookingLocationValue('return') || "—";
            const pickupLocationAddress = document.getElementById("fpPickLocationAddr")?.value.trim() || "";
            const pickupFlightNumber = document.getElementById("fpPickFlightNumber")?.value.trim() || "";
            const returnLocationAddress = document.getElementById("fpReturnLocationAddr")?.value.trim() || "";
            const returnFlightNumber = document.getElementById("fpReturnFlightNumber")?.value.trim() || "";
            const formatQuotationLocation = (location, exactAddress, flightNumber) => {
                const normalizedLocation = location.toLowerCase().replace(/[^a-z0-9]/g, "");

                if (normalizedLocation.includes("citihardware")) return location;
                if (normalizedLocation.includes("bicolinternationalairport")) {
                    return flightNumber ? `${location} - Flight No. ${flightNumber}` : location;
                }

                return exactAddress || location;
            };
            const pickupDisplay = formatQuotationLocation(pickupAddr, pickupLocationAddress, pickupFlightNumber);
            const returnDisplay = formatQuotationLocation(returnAddr, returnLocationAddress, returnFlightNumber);
            const itinerary = document.getElementById("fpDetails")?.value || "—";
            
            const fmtPickDate = rawPickDate ? new Date(rawPickDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : "—";
            const fmtPickTime = rawPickTime ? new Date('1970-01-01T' + rawPickTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : "—";
            const fmtRetDate = rawRetDate ? new Date(rawRetDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : "—";
            const fmtRetTime = rawRetTime ? new Date('1970-01-01T' + rawRetTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : "—";
            
            calculateTotalQuote();
            const totalAmount = document.getElementById("lblTotal")?.innerText || "₱0.00";
            const savedQuoteAmount = document.getElementById("savedQuoteAmount");
            const visibleSavedQuoteAmount = savedQuoteAmount ? savedQuoteAmount.innerText.trim() : "";
            const displayTotalAmount = savedQuoteTotalAmount ||
                (totalAmount === "₱0.00" && visibleSavedQuoteAmount && visibleSavedQuoteAmount !== "₱0.00"
                    ? visibleSavedQuoteAmount
                    : totalAmount);

        let inclusionsList = [];
        let exclusionsList = [];

        // Use saved data from server if available, otherwise read from form
        if (savedQuoteData && savedQuoteData.inclusionsList) {
            inclusionsList = savedQuoteData.inclusionsList.map(item => `+ ${item}`);
            exclusionsList = savedQuoteData.exclusionsList.map(item => `- ${item}`);
        } else if (rentalTypeRaw === 'with-driver') {
            // Fallback: Read from form
            const rows = document.querySelectorAll("#incExcTableBody tr");
            rows.forEach(row => {
                const itemLabel = row.querySelector(".inc-check").getAttribute("data-item");
                const isIncluded = row.querySelector(".inc-check").checked;
                const isExcluded = row.querySelector(".exc-check").checked;

                if (isIncluded) {
                    inclusionsList.push(`+ ${itemLabel}`);
                } else if (isExcluded) {
                    exclusionsList.push(`- ${itemLabel}`);
                }
            });
        }

        let incExcHTMLSection = "";
        if (rentalTypeRaw === 'with-driver' && (inclusionsList.length > 0 || exclusionsList.length > 0)) {
            const hasInc = inclusionsList.length > 0;
            const hasExc = exclusionsList.length > 0;
            const wrapperClass = (hasInc && hasExc) ? "incexc-wrapper cols-2" : "incexc-wrapper";

            incExcHTMLSection = `
                <div class="section-title"><i class="fa-solid fa-list-check"></i> Inclusions &amp; Exclusions</div>
                <div class="${wrapperClass}">
                    ${hasInc ? `
                        <div class="incexc-box inc">
                            <h4><i class="fa-solid fa-circle-plus"></i> Inclusions</h4>
                            <ul>
                                ${inclusionsList.map(item => `<li>${item}</li>`).join('')}
                            </ul>
                        </div>
                    ` : ''}
                    ${hasExc ? `
                        <div class="incexc-box exc">
                            <h4><i class="fa-solid fa-circle-minus"></i> Exclusions</h4>
                            <ul>
                                ${exclusionsList.map(item => `<li>${item}</li>`).join('')}
                            </ul>
                        </div>
                    ` : ''}
                </div>
            `;
        }

        let breakdownHTML = "";
        const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[character]);
        
        // Use saved breakdown data from server if available, otherwise read from form
        if (savedQuoteData && savedQuoteData.breakdownDetails) {
            const bd = savedQuoteData.breakdownDetails;
            
            if (rentalTypeRaw === 'with-driver') {
                // Build breakdown from saved data
                const fuelCost = (bd.distance / bd.consumption) * bd.fuelPrice;
                const baseTotal = bd.unitBase * bd.driverDays;
                const otTotal = bd.overtime * bd.driverOtHours;
                
                breakdownHTML = `
                    <tr><td>Rental Rate (₱${formatMoneyNumber(bd.unitBase)} × ${bd.driverDays} Day/s)</td><td>${formatMoney(baseTotal)}</td></tr>
                    ${bd.driverOtHours > 0 ? `<tr><td>Overtime Fee (₱${formatMoneyNumber(bd.overtime)} × ${bd.driverOtHours} Hr/s)</td><td>${formatMoney(otTotal)}</td></tr>` : ''}
                    ${fuelCost > 0 ? `<tr><td>Calculated Fuel Cost (${bd.distance}km @ ₱${formatMoneyNumber(bd.fuelPrice)}/L, ${bd.consumption}km/L)</td><td>${formatMoney(fuelCost)}</td></tr>` : ''}
                    ${bd.tollFees > 0 ? `<tr><td>Toll Fees</td><td>${formatMoney(bd.tollFees)}</td></tr>` : ''}
                    ${bd.parkingFees > 0 ? `<tr><td>Parking Fees</td><td>${formatMoney(bd.parkingFees)}</td></tr>` : ''}
                    ${bd.driverFee > 0 ? `<tr><td>Driver's Fee</td><td>${formatMoney(bd.driverFee)}</td></tr>` : ''}
                    ${bd.meals > 0 ? `<tr><td>Meals</td><td>${formatMoney(bd.meals)}</td></tr>` : ''}
                    ${bd.lodging > 0 ? `<tr><td>Lodging / Accommodation</td><td>${formatMoney(bd.lodging)}</td></tr>` : ''}
                    ${bd.misc > 0 ? `<tr><td>Miscellaneous Expenses</td><td>${formatMoney(bd.misc)}</td></tr>` : ''}
                `;
            } else {
                // Self-drive breakdown from saved data
                const baseTotal = bd.unitBase * bd.days;
                const otTotal = bd.overtimeFee != null && Number.isFinite(Number(bd.overtimeFee))
                    ? Number(bd.overtimeFee)
                    : bd.overtime * bd.selfOtHours;
                const deliveryFee = Number(bd.delivery) || 0;
                const returnFee = Number(bd.return) || 0;
                const discount = Math.min(baseTotal, Math.max(0, Number(bd.discount) || 0));
                const addOnsRows = (Array.isArray(bd.addOns) ? bd.addOns : [])
                    .map(addOn => `<tr><td>${escapeHtml(addOn.label || 'Add-on')}</td><td>${formatMoney(Number(addOn.rate) || 0)}</td></tr>`)
                    .join('');
                const depositRow = Number(bd.securityDeposit) > 0
                    ? `<tr><td>Security Deposit (separate)</td><td>${formatMoney(Number(bd.securityDeposit))}</td></tr>`
                    : '';
                
                breakdownHTML = `
                    <tr><td>Rental Rate (₱${formatMoneyNumber(bd.unitBase)} × ${bd.days} Day/s)</td><td>${formatMoney(baseTotal)}</td></tr>
                    ${bd.selfOtHours > 0 ? `<tr><td>${bd.overtimeConvertedToFullDay ? 'Overtime (converted to full-day rate)' : `Overtime Fee (₱${formatMoneyNumber(bd.overtime)} × ${bd.selfOtHours} Hr/s)`}</td><td>${formatMoney(otTotal)}</td></tr>` : ''}
                    ${addOnsRows}
                    ${discount > 0 ? `<tr><td>Multi-Day Discount</td><td>-${formatMoney(discount)}</td></tr>` : ''}
                    <tr><td>Delivery Fee</td><td>${deliveryFee === 0 ? 'Free' : formatMoney(deliveryFee)}</td></tr>
                    <tr><td>Return Fee</td><td>${returnFee === 0 ? 'Free' : formatMoney(returnFee)}</td></tr>
                    ${bd.childSeat > 0 ? `<tr><td>Child Seat Fee</td><td>${formatMoney(bd.childSeat)}</td></tr>` : ''}
                    ${depositRow}
                `;
            }
        } else {
            // Fallback: Build from form values
            if (rentalTypeRaw === 'with-driver') {
                const dist = parseFloat(document.getElementById("qqDistance").value) || 0;
                const price = parseFloat(document.getElementById("qqFuelPrice").value) || 0;
                const cons = parseFloat(document.getElementById("qqConsumption").value) || 1;
                const fuelCost = (dist / cons) * price;

                const baseRate = parseFloat(document.getElementById("qqUnitBase").value) || 0;
                const driverDays = parseFloat(document.getElementById("qqDriverDays").value) || 1;
                const otRate = parseFloat(document.getElementById("qqOvertime").value) || 0;
                const otHours = parseFloat(document.getElementById("qqDriverOtHours").value) || 0;

                const tolls = parseFloat(document.getElementById("qqTollFees").value) || 0;
                const parking = parseFloat(document.getElementById("qqParkingFees").value) || 0;
                const driverFee = parseFloat(document.getElementById("qqDriverFee").value) || 0;
                const meals = parseFloat(document.getElementById("qqMeals").value) || 0;
                const lodging = parseFloat(document.getElementById("qqLodging").value) || 0;
                const misc = parseFloat(document.getElementById("qqMisc").value) || 0;

                breakdownHTML = `
                    <tr><td>Rental Rate (₱${formatMoneyNumber(baseRate)} × ${driverDays} Day/s)</td><td>${formatMoney(baseRate * driverDays)}</td></tr>
                    ${otHours > 0 ? `<tr><td>Overtime Fee (₱${formatMoneyNumber(otRate)} × ${otHours} Hr/s)</td><td>${formatMoney(otRate * otHours)}</td></tr>` : ''}
                    ${fuelCost > 0 ? `<tr><td>Calculated Fuel Cost</td><td>${formatMoney(fuelCost)}</td></tr>` : ''}
                    ${tolls > 0 ? `<tr><td>Toll Fees</td><td>${formatMoney(tolls)}</td></tr>` : ''}
                    ${parking > 0 ? `<tr><td>Parking Fees</td><td>${formatMoney(parking)}</td></tr>` : ''}
                    ${driverFee > 0 ? `<tr><td>Driver's Fee</td><td>${formatMoney(driverFee)}</td></tr>` : ''}
                    ${meals > 0 ? `<tr><td>Meals</td><td>${formatMoney(meals)}</td></tr>` : ''}
                    ${lodging > 0 ? `<tr><td>Lodging / Accommodation</td><td>${formatMoney(lodging)}</td></tr>` : ''}
                    ${misc > 0 ? `<tr><td>Miscellaneous Expenses</td><td>${formatMoney(misc)}</td></tr>` : ''}
                `;
            } else {
                const sBaseRate = parseFloat(document.getElementById("qqSelfUnitBase").value) || 0;
                const sDays = parseFloat(document.getElementById("qqSelfDays").value) || 1;
                const sOtRate = parseFloat(document.getElementById("qqSelfOvertime").value) || 0;
                const sOtHours = parseFloat(document.getElementById("qqSelfOtHours").value) || 0;
                const sDel = parseFloat(document.getElementById("qqSelfDelivery").value) || 0;
                const sRet = parseFloat(document.getElementById("qqSelfReturn").value) || 0;
                const sDiscount = Math.min(sBaseRate * sDays, Math.max(0, parseFloat(document.getElementById("qqSelfDiscount").value) || 0));
                const sChild = parseFloat(document.getElementById("qqSelfChildSeat").value) || 0;

                breakdownHTML = `
                    <tr><td>Rental Rate (₱${formatMoneyNumber(sBaseRate)} × ${sDays} Day/s)</td><td>${formatMoney(sBaseRate * sDays)}</td></tr>
                    ${sOtHours > 0 ? `<tr><td>Overtime Fee (₱${formatMoneyNumber(sOtRate)} × ${sOtHours} Hr/s)</td><td>${formatMoney(sOtRate * sOtHours)}</td></tr>` : ''}
                    ${sDiscount > 0 ? `<tr><td>Multi-Day Discount</td><td>-${formatMoney(sDiscount)}</td></tr>` : ''}
                    <tr><td>Delivery Fee</td><td>${sDel === 0 ? 'Free' : formatMoney(sDel)}</td></tr>
                    <tr><td>Return Fee</td><td>${sRet === 0 ? 'Free' : formatMoney(sRet)}</td></tr>
                    ${sChild > 0 ? `<tr><td>Child Seat Fee</td><td>${formatMoney(sChild)}</td></tr>` : ''}
                `;
            }
        }

        const printWindow = window.open('', '_blank', 'width=900,height=1100');
        if (!printWindow) {
            showNotificationToast("Popup blocker detected. Please allow popups for this site.", "error");
            return;
        }
        
        const currentDate = new Date().toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });

        printWindow.document.write(`
            <html>
            <head>
                <title>Quotation - ${refNum}</title>
                <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
                <style>
                    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
                    * { box-sizing: border-box; font-family: 'Inter', sans-serif; margin: 0; padding: 0; }
                    body { padding: 36px 42px; color: #1e293b; background-color: #ffffff; line-height: 1.5; font-size: 14px; }
                    .header-container { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 18px; margin-bottom: 22px; }
                    .brand-side h1 { font-size: 21px; color: #0f172a; font-weight: 700; letter-spacing: -0.5px; margin-bottom: 3px; }
                    .brand-side p { font-size: 12px; color: #64748b; }
                    .quote-title-side { text-align: right; }
                    .quote-title-side h2 { font-size: 16px; color: #2563eb; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px; }
                    .quote-title-side p { font-size: 12px; color: #475569; font-weight: 500; line-height: 1.4; }
                    .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 30px; margin-bottom: 22px; padding-bottom: 18px; border-bottom: 1px solid #e2e8f0; }
                    .info-block h3 { font-size: 10.5px; text-transform: uppercase; color: #94a3b8; letter-spacing: 1px; margin-bottom: 8px; font-weight: 700; }
                    .info-block p { font-size: 13px; color: #334155; margin-bottom: 3px; }
                    .info-block .client-name { font-size: 15px; font-weight: 600; color: #0f172a; }
                    .section-title { font-size: 12.5px; text-transform: uppercase; color: #0f172a; font-weight: 700; letter-spacing: 0.5px; margin-bottom: 10px; display: flex; align-items: center; gap: 7px; }
                    .section-title i { color: #2563eb; font-size: 12px; }
                    .itinerary-box { background: #f8fafc; border-left: 3px solid #2563eb; padding: 14px 18px; border-radius: 0 6px 6px 0; margin-bottom: 20px; display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
                    .point-info h4 { font-size: 10px; text-transform: uppercase; color: #64748b; margin-bottom: 3px; letter-spacing: 0.5px; }
                    .point-info p { font-size: 13px; font-weight: 500; color: #1e293b; }
                    .incexc-wrapper { display: grid; gap: 14px; margin-bottom: 20px; }
                    .incexc-wrapper.cols-2 { grid-template-columns: 1fr 1fr; }
                    .incexc-box { padding: 13px 16px; border-radius: 6px; }
                    .incexc-box.inc { background: #f0fdf4; border: 1px solid #bbf7d0; }
                    .incexc-box.exc { background: #fef2f2; border: 1px solid #fecaca; }
                    .incexc-box h4 { font-size: 10.5px; text-transform: uppercase; font-weight: 700; margin-bottom: 8px; letter-spacing: 0.4px; display: flex; align-items: center; gap: 6px; }
                    .incexc-box.inc h4 { color: #166534; }
                    .incexc-box.exc h4 { color: #991b1b; }
                    .incexc-box ul { list-style: none; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 14px; }
                    .incexc-box li { font-size: 12.5px; font-weight: 500; }
                    .incexc-box.inc li { color: #15803d; }
                    .incexc-box.exc li { color: #b91c1c; }
                    .pricing-section { margin-top: 6px; margin-bottom: 22px; }
                    .pricing-table { width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; }
                    .pricing-table tr td { padding: 9px 16px; font-size: 13px; color: #475569; border-bottom: 1px solid #f1f5f9; }
                    .pricing-table tr td:last-child { text-align: right; font-weight: 600; color: #1e293b; }
                    .pricing-table tr:last-child td { border-bottom: none; }
                    .pricing-table tr.total td { background-color: #0f172a; color: #ffffff; font-size: 15px; font-weight: 700; padding: 13px 16px; }
                    .pricing-table tr.total td:last-child { color: #ffffff; }
                    .terms-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px 18px; margin-bottom: 24px; }
                    .terms-box h4 { font-size: 10.5px; text-transform: uppercase; color: #475569; font-weight: 700; margin-bottom: 6px; letter-spacing: 0.4px; }
                    .terms-box p { font-size: 11.5px; color: #64748b; line-height: 1.6; }
                    .notice-footer { border-top: 1px solid #e2e8f0; padding-top: 14px; margin-top: 18px; font-size: 10.5px; color: #94a3b8; text-align: center; line-height: 1.6; }
                    @media print { .incexc-wrapper, .itinerary-box, .pricing-table tr { break-inside: avoid; } }
                </style>
            </head>
            <body>
                <div class="header-container">
                    <div class="brand-side">
                        <h1>Mayon Rent a Car</h1>
                        <p>162 Purok 3, Brgy 17, Legazpi City 4500</p>
                        <p>mayonrentacar.com.ph | mayonrentacar@gmail.com</p>
                    </div>
                    <div class="quote-title-side">
                        <h2>Service Quotation</h2>
                        <p><strong>Quote No:</strong> ${refNum}</p>
                        <p><strong>Date:</strong> ${currentDate}</p>
                    </div>
                </div>

                <div class="info-grid">
                    <div class="info-block">
                        <h3>Prepared For</h3>
                        <p class="client-name">${clientName}</p>
                        <p><i class="fa-solid fa-phone" style="font-size:11px; color:#64748b;"></i> ${contactNo}</p>
                        <p><i class="fa-solid fa-envelope" style="font-size:11px; color:#64748b;"></i> ${emailAddr}</p>
                    </div>
                    <div class="info-block">
                        <h3>Rental Setup</h3>
                        <p><strong>Type:</strong> ${rentalTypeDisplay}</p>
                        ${rentalTypeRaw === 'with-driver' && serviceOption && serviceOption !== '—' ? `<p><strong>Service Option:</strong> ${serviceOption}</p>` : ''}
                        <p><strong>Vehicle Type:</strong> ${vehicleType}</p>
                    </div>
                </div>

                <div class="section-title"><i class="fa-solid fa-circle-info"></i> Booking Details</div>
                <div class="itinerary-box">
                    <div class="point-info">
                        <h4>Pickup Schedule</h4>
                        <p>${fmtPickDate} @ ${fmtPickTime}</p>
                    </div>
                    <div class="point-info">
                        <h4>Pickup Details</h4>
                        <p>${pickupDisplay}</p>
                    </div>
                    
                    ${rentalTypeRaw !== 'with-driver' ? `
                        <div class="point-info">
                            <h4>Return Schedule</h4>
                            <p>${fmtRetDate} @ ${fmtRetTime}</p>
                        </div>
                        <div class="point-info">
                            <h4>Return Location</h4>
                            <p>${returnDisplay}</p>
                        </div>
                    ` : ''}
                    <div class="point-info">
                        <h4>Route / Destination Details</h4>
                        <p style="white-space: pre-wrap; font-weight: 400; color: #475569;">${itinerary}</p>
                    </div>
                </div>

                ${incExcHTMLSection}

                <div class="section-title"><i class="fa-solid fa-receipt"></i> Cost Breakdown</div>
                <div class="pricing-section">
                    <table class="pricing-table">
                        <tbody>
                            ${breakdownHTML}
                            <tr class="total"><td>Total Amount Due</td><td>${displayTotalAmount}</td></tr>
                        </tbody>
                    </table>
                </div>

                <div class="terms-box">
                    <h4>Terms &amp; Validity</h4>
                    <p>This quotation is valid for 7 days from the date issued and is subject to vehicle availability at the time of booking confirmation. Rates are inclusive only of the items indicated above; all other expenses not listed remain the client's responsibility. A signed booking confirmation and required downpayment are needed to secure this reservation.</p>
                </div>

                <div class="notice-footer">
                    <p>© 2026 Mayon Rent a Car, Inc. All Rights Reserved.</p>
                </div>

                <script>
                    window.onload = function() {
                        window.print();
                        setTimeout(function() { window.close(); }, 500);
                    };
                </script>
            </body>
            </html>
        `);
            printWindow.document.close();
        } catch (error) {
            console.error("Error generating PDF:", error);
            console.error("Error stack:", error.stack);
            showNotificationToast("Error: " + (error.message || "Unknown PDF error"), "error");
        }
        return;
    }
}

async function prepareNewBookingForm(rentalType) {
    let locationOptions = { pickup: [], returns: [] };
    try {
        locationOptions = await loadBookingLocationOptions();
    } catch (error) {
        console.error('Unable to load self-drive location options:', error);
        showNotificationToast('Could not load location choices. Please try again later.', 'error');
    }
    populateBookingLocationOptions(locationOptions, '', '');

    const tempRef = "NEW-" + Math.floor(10000 + Math.random() * 90000);
    
    document.getElementById("fpRef").innerText = tempRef;
    document.getElementById("fpEditRef").value = "NEW_BOOKING_FLAG";

    document.getElementById("fpName").value = "";
    document.getElementById("fpStatus").value = "Open"; 
    document.getElementById("fpContact").value = "";
    document.getElementById("fpEmail").value = "";
    document.getElementById("fpArea").value = "";
    document.getElementById("fpServiceOption").value = "";
    document.getElementById("fpPassengers").value = "";
    
    document.getElementById("fpPickDate").value = "";
    document.getElementById("fpPickTime").value = "";
    setBookingLocationValue('pickup', '');
    
    document.getElementById("fpReturnDate").value = "";
    document.getElementById("fpReturnTime").value = "";
    setBookingLocationValue('return', '');
    
    document.getElementById("fpDetails").value = "";
    document.getElementById("fpRentalType").value = rentalType;
    
    toggleReturnScheduleVisibility(rentalType);

    const drawer = document.getElementById("quickQuoteDrawer");
    if (drawer) {
        drawer.style.display = "none";
        drawer.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('quick-quote-open');
    document.getElementById('systemQuotationView').style.display = 'none';
    const oldBtn = document.getElementById("dynamicQuickQuoteBtn");
    if (oldBtn) oldBtn.remove();

    document.getElementById("mainDashboardView").style.display = "none";
    document.getElementById("fullPageDetailsView").style.display = "block";
    bookingDetailsReturnScrollY = window.scrollY;
    bookingDetailsReturnButton = null;
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.getElementById('bookingDetailsTitle')?.focus({ preventScroll: true });
    bookingDetailsInitialState = getBookingDetailsFormState();
}

function toggleReturnScheduleVisibility(rentalType) {
    const returnSection = document.getElementById("returnScheduleSection");
    const serviceOptionSection = document.getElementById("serviceOptionSection");
    
    if (!returnSection && !serviceOptionSection) return;

    const rDate = document.getElementById("fpReturnDate");
    const rTime = document.getElementById("fpReturnTime");
    const serviceOption = document.getElementById("fpServiceOption");
    const isSelfDrive = rentalType !== "with-driver";

    toggleBookingLocationControl('pickup', isSelfDrive);
    toggleBookingLocationControl('return', isSelfDrive);

    if (rentalType === "with-driver") {
        // Hide return schedule for with-driver
        if (returnSection) returnSection.style.display = "none";
        if (rDate) rDate.value = "";
        if (rTime) rTime.value = "";
        setBookingLocationValue('return', '');
        
        // Show service option for with-driver
        if (serviceOptionSection) serviceOptionSection.style.display = "block";
        if (serviceOption) { serviceOption.disabled = false; serviceOption.removeAttribute("readonly"); }
    } else {
        // Show return schedule for self-drive
        if (returnSection) returnSection.style.display = "block";
        if (rDate) { rDate.disabled = false; rDate.removeAttribute("readonly"); }
        if (rTime) { rTime.disabled = false; rTime.removeAttribute("readonly"); }
        ['fpReturnAddr', 'fpReturnAddrSelect'].forEach((id) => {
            const locationField = document.getElementById(id);
            if (locationField) { locationField.disabled = false; locationField.removeAttribute("readonly"); }
        });
        
        // Hide service option for self-drive
        if (serviceOptionSection) serviceOptionSection.style.display = "none";
        if (serviceOption) serviceOption.value = "";
    }
}

// ========================================================
// USER MANAGEMENT FUNCTIONS
// ========================================================

function showView(viewType, { replaceRoute = false } = {}) {
    localStorage.setItem('adminActiveView', viewType);
    syncAdminRoute(viewType, replaceRoute);

    const mainDashboardView = document.getElementById('mainDashboardView');
    const systemQuotationView = document.getElementById('systemQuotationView');
    if (systemQuotationView) systemQuotationView.style.display = 'none';
    const fullPageDetailsView = document.getElementById('fullPageDetailsView');
    const userManagementView = document.getElementById('userManagementView');
    const vehicleManagementView = document.getElementById('vehicleManagementView');
    const vehicleApprovalView = document.getElementById('vehicleApprovalView');
    const accountSettingsView = document.getElementById('accountSettingsView');
    const vehicleEditView = document.getElementById('vehicleEditView');
    const financeManagementView = document.getElementById('financeManagementView');

    const ratesManagementView = document.getElementById('ratesManagementView');
    const operationalReportsView = document.getElementById('operationalReportsView');
    const activityLogView = document.getElementById('activityLogView');

    if (mainDashboardView) mainDashboardView.style.display = viewType === 'dashboard' ? 'block' : 'none';
    if (fullPageDetailsView) fullPageDetailsView.style.display = viewType === 'details' ? 'block' : 'none';
    if (userManagementView) userManagementView.style.display = viewType === 'userManagement' ? 'block' : 'none';
    if (vehicleManagementView) vehicleManagementView.style.display = viewType === 'vehicleManagement' ? 'block' : 'none';
    if (vehicleApprovalView) vehicleApprovalView.style.display = viewType === 'vehicleApproval' ? 'block' : 'none';
    if (accountSettingsView) accountSettingsView.style.display = viewType === 'accountSettings' ? 'block' : 'none';
    if (vehicleEditView) vehicleEditView.style.display = viewType === 'vehicleEdit' ? 'block' : 'none';
    if (financeManagementView) financeManagementView.style.display = viewType === 'financeManagement' ? 'block' : 'none';
    if (ratesManagementView) ratesManagementView.style.display = viewType === 'ratesManagement' ? 'block' : 'none';
    if (operationalReportsView) operationalReportsView.style.display = viewType === 'operationalReports' ? 'block' : 'none';
    if (activityLogView) activityLogView.style.display = viewType === 'activityLog' ? 'block' : 'none';

    if (window.matchMedia('(max-width: 767px)').matches) {
        document.getElementById('sidebar')?.classList.remove('active');
    }

    const navItems = document.querySelectorAll('.sidebar .nav-item');
    navItems.forEach(item => {
        item.classList.remove('active');
        item.removeAttribute('aria-current');
    });

    let activeNavItem = null;
    if (viewType === 'dashboard') {
        activeNavItem = getNavItemByIcon('fa-calendar-check');
    } else if (viewType === 'financeManagement') {
        activeNavItem = getNavItemByIcon('fa-wallet');
    } else if (viewType === 'userManagement') {
        activeNavItem = getNavItemByIcon('fa-users');
    } else if (viewType === 'vehicleManagement' || viewType === 'vehicleApproval' || viewType === 'vehicleEdit') {
        activeNavItem = getNavItemByIcon('fa-car');
    } else if (viewType === 'accountSettings') {
        activeNavItem = getNavItemByIcon('fa-sliders');
        loadAccountSettings();
    } else if (viewType === 'ratesManagement') {
        activeNavItem = getNavItemByIcon('fa-tags');
        syncRatesTabControls();
    } else if (viewType === 'operationalReports') {
        activeNavItem = getNavItemByIcon('fa-chart-column');
    } else if (viewType === 'activityLog') {
        activeNavItem = getNavItemByIcon('fa-clock-rotate-left');
    }

    if (activeNavItem) {
        activeNavItem.classList.add('active');
        activeNavItem.setAttribute('aria-current', 'page');
    }
    document.querySelectorAll('#fleetSubmenu .nav-submenu-item').forEach(item => {
        const isCurrent = item.dataset.fleetView === viewType ||
            (viewType === 'vehicleEdit' && item.dataset.fleetView === 'vehicleManagement');
        item.classList.toggle('active', isCurrent);
        if (isCurrent) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });
}

let _affiliatePayoutRequests = [];

function openAffiliatePayouts() {
    if (currentUser?.role !== 'admin') return;
    showView('financeManagement');
    loadAffiliatePayoutRequests();
}

function setAffiliatePayoutMessage(message, isError = false) {
    const element = document.getElementById('affiliatePayoutManagementMessage');
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('is-error', isError);
    element.classList.toggle('is-success', Boolean(message) && !isError);
    element.hidden = !message;
}

async function loadAffiliatePayoutRequests() {
    if (currentUser?.role !== 'admin' || !ensureAuth()) return;
    setAffiliatePayoutMessage('');
    try {
        const { response, data } = await requestJson('/affiliate/payout-requests', {
            headers: getAuthHeaders()
        });
        if (!response.ok || !Array.isArray(data.requests)) {
            throw new Error(data.error || 'Unable to load affiliate payout requests.');
        }
        _affiliatePayoutRequests = data.requests;
        renderAffiliatePayoutRequests();
    } catch (error) {
        console.error('Unable to load affiliate payout requests:', error);
        setAffiliatePayoutMessage(error.message || 'Unable to load payout requests.', true);
        const tbody = document.getElementById('affiliatePayoutManagementBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="7">Payout requests could not be loaded.</td></tr>';
    }
}

function renderAffiliatePayoutRequests() {
    const tbody = document.getElementById('affiliatePayoutManagementBody');
    if (!tbody) return;
    if (!_affiliatePayoutRequests.length) {
        tbody.innerHTML = '<tr><td colspan="7">No affiliate payout requests yet.</td></tr>';
        return;
    }
    tbody.innerHTML = _affiliatePayoutRequests.map(request => {
        const requestedDate = new Date(request.requestedAt);
        const requestedAt = Number.isNaN(requestedDate.getTime()) ? '—' : requestedDate.toLocaleString();
        const destination = [
            request.payoutDestination?.bankName
                ? `Bank: ${request.payoutDestination.bankName} · ${request.payoutDestination.accountName || ''} · ${request.payoutDestination.accountNumber || ''}`
                : '',
            request.payoutDestination?.gcashNumber ? `GCash: ${request.payoutDestination.gcashNumber}` : ''
        ].filter(Boolean).join('<br>') || 'No payout details';
        const actions = request.status === 'Pending'
            ? `<button type="button" class="btn-primary" data-payout-action="Paid" data-payout-id="${escapeUserMarkup(request.id)}">Mark Paid</button>
               <button type="button" class="btn-secondary" data-payout-action="Rejected" data-payout-id="${escapeUserMarkup(request.id)}">Reject</button>`
            : '—';
        return `
            <tr>
                <td data-label="Affiliate"><strong>${escapeUserMarkup(request.affiliateName)}</strong><small>${escapeUserMarkup(request.affiliateEmail)}</small></td>
                <td data-label="Requested">${escapeUserMarkup(requestedAt)}</td>
                <td data-label="Amount">${formatMoney(request.amount)}</td>
                <td data-label="Payment Destination">${escapeUserMarkup(destination).replace(/&lt;br&gt;/g, '<br>')}</td>
                <td data-label="Status">${escapeUserMarkup(request.status)}</td>
                <td data-label="Review Note">${escapeUserMarkup(request.reviewNote || '—')}</td>
                <td data-label="Actions">${actions}</td>
            </tr>`;
    }).join('');
}

async function reviewAffiliatePayoutRequest(requestId, status) {
    if (currentUser?.role !== 'admin') return;
    let reviewNote = '';
    if (status === 'Paid' && !window.confirm('Confirm that this payout has been sent to the affiliate?')) return;
    if (status === 'Rejected') {
        reviewNote = window.prompt('Reason for rejecting this payout request:');
        if (reviewNote === null) return;
        if (!reviewNote.trim()) {
            setAffiliatePayoutMessage('Add a reason before rejecting a payout request.', true);
            return;
        }
    }
    try {
        const { response, data } = await requestJson(`/affiliate/payout-requests/${encodeURIComponent(requestId)}`, {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify({ status, reviewNote })
        });
        if (!response.ok) throw new Error(data.error || 'Unable to update the payout request.');
        setAffiliatePayoutMessage(status === 'Paid' ? 'Payout marked as paid.' : 'Payout request rejected.');
        await loadAffiliatePayoutRequests();
    } catch (error) {
        console.error('Unable to review affiliate payout request:', error);
        setAffiliatePayoutMessage(error.message || 'Unable to update the payout request.', true);
    }
}

document.getElementById('refreshAffiliatePayouts')?.addEventListener('click', loadAffiliatePayoutRequests);
document.getElementById('affiliatePayoutManagementBody')?.addEventListener('click', event => {
    const button = event.target.closest('button[data-payout-action]');
    if (button) reviewAffiliatePayoutRequest(button.dataset.payoutId, button.dataset.payoutAction);
});

function openOperationalReports() {
    showView('operationalReports');
    loadOperationalReports();
}

function openActivityLog() {
    showView('activityLog');
    loadActivityLog();
}

function renderReportTable(bodyId, rows, emptyMessage) {
    const tbody = document.getElementById(bodyId);
    if (!tbody) return;
    const columnLabels = Array.from(
        tbody.closest('table')?.querySelectorAll('thead th') || [],
        header => header.textContent.trim()
    );
    tbody.innerHTML = rows.length
        ? rows.map(row => `
            <tr>
                <td data-label="${escapeUserMarkup(columnLabels[0] || 'Category')}">${escapeUserMarkup(row.label)}</td>
                <td data-label="${escapeUserMarkup(columnLabels[1] || 'Count')}">${Number(row.count).toLocaleString('en-PH')}</td>
            </tr>`).join('')
        : `<tr><td colspan="2" class="dashboard-empty-state">${emptyMessage}</td></tr>`;
}

function renderOperationalReport(report) {
    const summary = report.summary;
    const summaryCards = [
        ['Bookings', summary.totalBookings],
        ['Cancellations', summary.cancelledBookings],
        ['Cancellation rate', `${summary.cancellationRate}%`],
        ['Available vehicles (current)', summary.activeFleetVehicles]
    ];
    document.getElementById('reportsSummary').innerHTML = summaryCards.map(([label, value]) => `
        <div class="report-summary-card">
            <span>${label}</span>
            <strong>${Number.isFinite(value) ? value.toLocaleString('en-PH') : value}</strong>
        </div>`).join('');

    renderReportTable('reportServicesBody', report.bookingsByService, 'No bookings for this date range.');
    renderReportTable('reportLocationsBody', report.bookingsByLocation, 'No bookings for this date range.');
    renderReportTable('reportVehicleTypesBody', report.vehicleTypeDemand, 'No active bookings for this date range.');
    renderReportTable('reportCancellationsBody', report.cancellationsByStatus, 'No cancellations for this date range.');
}

async function loadOperationalReports() {
    if (!ensureAuth()) return;

    const errorMessage = document.getElementById('reportsError');
    errorMessage.hidden = true;
    const query = new URLSearchParams();
    const from = document.getElementById('reportFromDate').value;
    const to = document.getElementById('reportToDate').value;
    if (from) query.set('from', from);
    if (to) query.set('to', to);

    try {
        const { response, data } = await requestJson(`/reports/operations?${query}`, {
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error(data.error || 'Failed to load operational reports.');
        renderOperationalReport(data.report);
    } catch (error) {
        console.error('Error loading operational reports:', error);
        errorMessage.textContent = error.message || 'Unable to load operational reports.';
        errorMessage.hidden = false;
    }
}

function formatActivityDetails(details = {}) {
    if (!details || typeof details !== 'object') details = {};
    const parts = [];
    if (Array.isArray(details.changedFields) && details.changedFields.length) {
        parts.push(`Fields: ${details.changedFields.join(', ')}`);
    }
    if (Array.isArray(details.changedCategories) && details.changedCategories.length) {
        parts.push(`Rate groups: ${details.changedCategories.join(', ')}`);
    }
    if (details.fromStatus || details.toStatus) {
        parts.push(`Status: ${details.fromStatus || '—'} → ${details.toStatus || '—'}`);
    }
    if (details.pickupDate) parts.push(`Pickup: ${details.pickupDate}`);
    if (details.role) parts.push(`Role: ${details.role}`);
    if (details.passwordChanged) parts.push('Password changed');
    return parts.join(' · ') || '—';
}

function renderActivityLog(events) {
    const tbody = document.getElementById('activityLogBody');
    if (!tbody) return;
    tbody.innerHTML = events.length ? events.map(event => {
        const timestamp = new Date(event.timestamp);
        const when = Number.isNaN(timestamp.getTime())
            ? '—'
            : timestamp.toLocaleString('en-PH', { timeZone: 'Asia/Manila' });
        const action = String(event.action || '').replace(/_/g, ' ');
        return `
            <tr>
                <td data-label="When">${escapeUserMarkup(when)}</td>
                <td data-label="Who">${escapeUserMarkup(event.actor || 'Unknown')}</td>
                <td data-label="Action">${escapeUserMarkup(action)}</td>
                <td data-label="Record">${escapeUserMarkup(`${event.entityType || ''} ${event.entityId || ''}`.trim())}</td>
                <td data-label="Details">${escapeUserMarkup([event.summary, formatActivityDetails(event.details)].filter(Boolean).join(' · '))}</td>
            </tr>`;
    }).join('') : '<tr><td colspan="5" class="dashboard-empty-state">No activity recorded yet.</td></tr>';
}

async function loadActivityLog() {
    if (!ensureAuth()) return;

    const message = document.getElementById('activityLogMessage');
    message.hidden = true;
    const query = new URLSearchParams({ limit: '200' });
    const entityType = document.getElementById('activityEntityFilter').value;
    const entityId = document.getElementById('activityRecordFilter').value.trim();
    if (entityType) query.set('entityType', entityType);
    if (entityId) query.set('entityId', entityId);

    try {
        const { response, data } = await requestJson(`/activity-log?${query}`, {
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error(data.error || 'Failed to load activity history.');
        renderActivityLog(data.events);
    } catch (error) {
        console.error('Error loading activity log:', error);
        message.textContent = error.message || 'Unable to load activity history.';
        message.hidden = false;
    }
}

function loadAccountSettings() {
    // Populate fields from currentUser
    const fullname = (currentUser && currentUser.fullname) ? currentUser.fullname : '';
    const parts = fullname.split(' ');
    const first = parts.shift() || '';
    const last = parts.join(' ') || '';

    document.getElementById('accFirstName').value = first;
    document.getElementById('accLastName').value = last;
    document.getElementById('accEmail').value = (currentUser && currentUser.email) ? currentUser.email : '';
    document.getElementById('accMobile').value = (currentUser && currentUser.mobile)
        ? String(currentUser.mobile).replace(/^(?:\+63|63|0)\s*/, '')
        : '';
    document.getElementById('accPassword').value = '';
    document.getElementById('accPasswordConfirm').value = '';
    document.getElementById('accFormError').style.display = 'none';

    // Attach handlers
    document.getElementById('accCancelBtn').onclick = () => { showView('dashboard'); };
    document.getElementById('accSaveBtn').onclick = saveAccountSettings;
}

async function saveAccountSettings() {
    const first = document.getElementById('accFirstName').value.trim();
    const last = document.getElementById('accLastName').value.trim();
    const email = document.getElementById('accEmail').value.trim();
    const mobileInput = document.getElementById('accMobile').value.trim();
    const mobile = mobileInput ? `+63${mobileInput.replace(/^(?:\+63|63|0)\s*/, '')}` : '';
    const pwd = document.getElementById('accPassword').value;
    const pwdConfirm = document.getElementById('accPasswordConfirm').value;
    const errDiv = document.getElementById('accFormError');

    errDiv.style.display = 'none';

    if (!first) { errDiv.textContent = 'First name is required.'; errDiv.style.display = 'block'; return; }
    if (!email || !email.includes('@')) { errDiv.textContent = 'Please provide a valid email.'; errDiv.style.display = 'block'; return; }
    if (pwd && pwd.length < 6) { errDiv.textContent = 'Password must be at least 6 characters.'; errDiv.style.display = 'block'; return; }
    if (pwd && pwd !== pwdConfirm) { errDiv.textContent = 'Passwords do not match.'; errDiv.style.display = 'block'; return; }

    const fullname = last ? `${first} ${last}` : first;

    const payload = { fullname, email, mobile };
    if (pwd) payload.password = pwd;

    try {
        const response = await fetch(`${API_URL}/users/${currentUser.id}`, {
            method: 'PUT',
            headers: getAuthHeaders(),
            body: JSON.stringify(payload)
        });

        const result = await response.json();
        if (!response.ok) {
            errDiv.textContent = result.error || 'Failed to update account.';
            errDiv.style.display = 'block';
            return;
        }

        // Update local currentUser and localStorage
        currentUser.fullname = result.user.fullname;
        currentUser.email = result.user.email;
        currentUser.mobile = mobile || currentUser.mobile;
        localStorage.setItem('currentUser', JSON.stringify(currentUser));

        showNotificationToast('Account updated successfully', 'success');
        showView('dashboard');
        updateUserDisplay();
    } catch (err) {
        console.error('Error saving account settings:', err);
        errDiv.textContent = 'Network error while saving.';
        errDiv.style.display = 'block';
    }
}

let _allUsers = [];

async function loadUsers() {
    if (!ensureAuth()) return;

    try {
        const { response, data } = await requestJson('/users', {
            headers: getAuthHeaders()
        });

        if (!response.ok) throw new Error(data.error || 'Failed to load users');
        _allUsers = data.users;
        applyUserFilters();
        showView('userManagement');
    } catch (error) {
        console.error("Error loading users:", error);
        alert('Failed to load users');
    }
}

function openUsers() {
    localStorage.removeItem('adminActiveUserRole');
    localStorage.removeItem('adminActiveTeamRole');
    document.getElementById('usersSearch').value = '';
    const roleFilter = document.getElementById('usersRoleFilter');
    if (roleFilter) roleFilter.value = '';
    document.getElementById('usersStatusFilter').value = '';
    loadUsers();
}

function toggleSidebarSubmenu(event, submenuId) {
    event.preventDefault();
    const submenu = document.getElementById(submenuId);
    const button = event.currentTarget;
    if (!submenu || !button) return;

    const sidebar = document.getElementById('sidebar');
    const expandToShowSubmenu = window.innerWidth >= 768 && sidebar?.classList.contains('collapsed');
    if (expandToShowSubmenu) {
        sidebar.classList.remove('collapsed');
        const sidebarToggle = document.getElementById('toggleBtn');
        sidebarToggle?.setAttribute('aria-expanded', 'true');
        sidebarToggle?.setAttribute('aria-label', 'Collapse navigation');
    }

    const isOpen = expandToShowSubmenu || submenu.classList.contains('hidden')
        ? true
        : !submenu.classList.contains('is-open');
    submenu.classList.toggle('hidden', !isOpen);
    submenu.classList.toggle('is-open', isOpen);
    submenu.style.display = isOpen ? 'flex' : 'none';
    button.setAttribute('aria-expanded', String(isOpen));
    button.querySelector('.nav-item-chevron')?.classList.toggle('is-open', isOpen);
}

function applyUserFilters() {
    const searchTerm = (document.getElementById('usersSearch')?.value || '').trim().toLowerCase();
    const role = document.getElementById('usersRoleFilter')?.value || '';
    const status = document.getElementById('usersStatusFilter')?.value || '';

    if (role) localStorage.setItem('adminActiveUserRole', role);
    else localStorage.removeItem('adminActiveUserRole');

    const filteredUsers = _allUsers.filter(user => {
        const searchableText = [user.fullname, user.email, user.mobile]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
        const matchesSearch = !searchTerm || searchableText.includes(searchTerm);
        const matchesRole = !role || user.role === role;
        const matchesStatus = !status || (status === 'active' ? user.active !== false : user.active === false);
        return matchesSearch && matchesRole && matchesStatus;
    });

    renderUsersTable(filteredUsers);
}

function escapeUserMarkup(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

function renderUsersTable(users) {
    const tbody = document.getElementById('usersTableBody');
    if (!tbody) return;

    if (!tbody.dataset.actionsBound) {
        tbody.addEventListener('click', event => {
            const button = event.target.closest('button[data-user-action]');
            if (!button) return;
            const user = _allUsers.find(item => item.id === button.dataset.userId);
            if (!user) return;

            if (button.dataset.userAction === 'edit') editUser(user.id);
            else if (button.dataset.userAction === 'delete') deleteUser(user.id, user.email);
        });
        tbody.dataset.actionsBound = 'true';
    }

    const roleLabels = { admin: 'Admin', affiliate: 'Affiliate', customer: 'Customer', driver: 'Driver' };
    tbody.innerHTML = users.length ? users.map(user => {
        const role = roleLabels[user.role] || 'Unknown';
        const active = user.active !== false;
        return `
            <tr>
                <td data-label="Name">${escapeUserMarkup(user.fullname)}</td>
                <td data-label="Email">${escapeUserMarkup(user.email)}</td>
                <td data-label="Phone number">${escapeUserMarkup(user.mobile || 'N/A')}</td>
                <td data-label="Role"><span class="user-role-badge user-role-${escapeUserMarkup(user.role)}">${role}</span></td>
                <td data-label="Affiliate account">${escapeUserMarkup(user.affiliateAccount || 'N/A')}</td>
                <td data-label="Status"><span class="user-status-badge ${active ? 'is-active' : 'is-inactive'}">${active ? 'Active' : 'Inactive'}</span></td>
                <td data-label="Actions" class="user-row-actions">
                    <button type="button" class="btn-action btn-edit" data-user-action="edit" data-user-id="${escapeUserMarkup(user.id)}" title="Edit user" aria-label="Edit ${escapeUserMarkup(user.fullname)}"><i class="fa-solid fa-pencil" aria-hidden="true"></i></button>
                    <button type="button" class="btn-action btn-delete" data-user-action="delete" data-user-id="${escapeUserMarkup(user.id)}" title="Delete user" aria-label="Delete ${escapeUserMarkup(user.fullname)}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                </td>
            </tr>`;
    }).join('') : '<tr><td class="users-empty-state" colspan="7">No users found.</td></tr>';
}

let _selectedUserDocuments = [];
let _existingUserDocuments = [];
let _userPhotoPreviewUrl = null;
let _removeExistingUserPhoto = false;

function showUserFormTab(tabName, focusTab = false) {
    document.querySelectorAll('#userForm .user-modal-tab').forEach(tab => {
        const isActive = tab.dataset.userTab === tabName;
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (isActive && focusTab) tab.focus();
    });

    document.querySelectorAll('#userForm .user-modal-tab-panel').forEach(panel => {
        panel.hidden = panel.dataset.userTabPanel !== tabName;
    });
}

function openAddUserModal() {
    document.getElementById('modalTitle').textContent = 'Add User';
    document.querySelector('.user-modal-header-hint').textContent = 'Create a user profile and assign their access role.';
    showUserFormTab('profile');
    document.getElementById('userForm').reset();
    document.getElementById('userForm').dataset.userId = '';
    const passwordInput = document.getElementById('uPassword');
    const confirmInput = document.getElementById('uPasswordConfirm');
    if (passwordInput) passwordInput.required = true;
    if (confirmInput) confirmInput.required = true;
    document.querySelectorAll('#uPassword, #uPasswordConfirm').forEach(input => {
        input.labels[0]?.querySelector('.required-mark')?.classList.remove('is-hidden');
    });
    document.getElementById('userFormSubmitButton').textContent = 'Create';
    document.getElementById('uActive').checked = true;
    document.getElementById('userFormError').style.display = 'none';
    resetUserPhotoPreview();
    _selectedUserDocuments = [];
    _existingUserDocuments = [];
    renderUserDocumentList();
    document.getElementById('userModal').style.display = 'flex';
}

function closeUserModal() {
    document.getElementById('userModal').style.display = 'none';
    resetUserPhotoPreview();
    _selectedUserDocuments = [];
    _existingUserDocuments = [];
    renderUserDocumentList();
}

function resetUserPhotoPreview() {
    if (_userPhotoPreviewUrl) {
        URL.revokeObjectURL(_userPhotoPreviewUrl);
        _userPhotoPreviewUrl = null;
    }
    _removeExistingUserPhoto = false;
    const wrap = document.getElementById('uPhotoPreviewWrap');
    if (wrap) wrap.innerHTML = '<span id="uPhotoPreviewText">Add photo</span>';
    const photoInput = document.getElementById('uPhoto');
    if (photoInput) photoInput.value = '';
    const removeBtn = document.getElementById('uRemovePhotoBtn');
    if (removeBtn) removeBtn.style.display = 'none';
}

function handleUserPhotoSelected(input) {
    const file = input.files && input.files[0];
    const wrap = document.getElementById('uPhotoPreviewWrap');
    if (!file || !wrap) return;

    if (_userPhotoPreviewUrl) URL.revokeObjectURL(_userPhotoPreviewUrl);
    _userPhotoPreviewUrl = URL.createObjectURL(file);
    _removeExistingUserPhoto = false;
    wrap.innerHTML = `<img src="${_userPhotoPreviewUrl}" alt="Profile photo preview">`;
    const removeBtn = document.getElementById('uRemovePhotoBtn');
    if (removeBtn) removeBtn.style.display = 'inline-block';
}

function removeUserPhoto() {
    resetUserPhotoPreview();
    _removeExistingUserPhoto = true;
}

function handleUserDocumentsSelected(input) {
    const newFiles = Array.from(input.files || []);
    const remainingSlots = 10 - (_existingUserDocuments.length + _selectedUserDocuments.length);
    _selectedUserDocuments.push(...newFiles.slice(0, Math.max(0, remainingSlots)));
    input.value = '';
    renderUserDocumentList();
}

function removeSelectedUserDocument(index) {
    _selectedUserDocuments.splice(index, 1);
    renderUserDocumentList();
}

async function removeExistingUserDocument(filename) {
    const userId = document.getElementById('userForm').dataset.userId;
    if (!userId || !ensureAuth()) return;
    if (!confirm('Remove this document?')) return;

    try {
        const { response, data } = await requestJson(`/users/${userId}/documents/${encodeURIComponent(filename)}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error(data.error || 'Failed to remove document');
        _existingUserDocuments = _existingUserDocuments.filter(doc => doc.filename !== filename);
        renderUserDocumentList();
    } catch (error) {
        console.error('Error removing document:', error);
        showNotificationToast('Failed to remove document', 'error');
    }
}

function renderUserDocumentList() {
    const list = document.getElementById('uDocumentList');
    const totalCount = _existingUserDocuments.length + _selectedUserDocuments.length;
    const count = document.getElementById('uDocCount');
    if (count) count.textContent = `${totalCount}/10`;
    if (!list) return;

    const existingItems = _existingUserDocuments.map(doc => `
        <li>
            <span>${doc.originalName || doc.filename}</span>
            <button type="button" class="icon-button document-remove-button" onclick="removeExistingUserDocument('${doc.filename}')" title="Remove document" aria-label="Remove document"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </li>`).join('');

    const newItems = _selectedUserDocuments.map((file, index) => `
        <li>
            <span>${file.name}</span>
            <button type="button" class="icon-button document-remove-button" onclick="removeSelectedUserDocument(${index})" title="Remove document" aria-label="Remove document"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </li>`).join('');

    list.innerHTML = existingItems + newItems;
}

async function editUser(userId) {
    if (!ensureAuth()) return;

    try {
        const { response, data } = await requestJson(`/users/${userId}`, {
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error(data.error || 'Failed to load user');

        const user = data.user;
        document.getElementById('modalTitle').textContent = 'Edit User';
        document.querySelector('.user-modal-header-hint').textContent = 'Update this user’s profile and account access.';
        showUserFormTab('profile');
        document.getElementById('userForm').reset();
        document.getElementById('userForm').dataset.userId = user.id;
        document.getElementById('userFormSubmitButton').textContent = 'Save Changes';

        document.getElementById('uEmail').value = user.email || '';

        const nameParts = (user.fullname || '').split(' ');
        const legacyFirstName = nameParts.shift() || '';
        document.getElementById('uFirstName').value = user.firstName || legacyFirstName;
        document.getElementById('uLastName').value = user.lastName || nameParts.join(' ');

        document.getElementById('uMobile').value = (user.mobile || '').replace(/^\+63/, '');
        document.getElementById('uRole').value = user.role;
        document.getElementById('uCorporate').checked = user.eligibleForCorporateBookings === true;
        document.getElementById('uRegion').value = user.region || '';
        document.getElementById('uAddress').value = user.address || '';
        document.getElementById('uTin').value = user.tin || '';
        document.getElementById('uActive').checked = user.active !== false;

        const passwordInput = document.getElementById('uPassword');
        const confirmInput = document.getElementById('uPasswordConfirm');
        if (passwordInput) passwordInput.required = false;
        if (confirmInput) confirmInput.required = false;
        document.querySelectorAll('#uPassword, #uPasswordConfirm').forEach(input => {
            input.labels[0]?.querySelector('.required-mark')?.classList.add('is-hidden');
        });

        document.getElementById('userFormError').style.display = 'none';
        resetUserPhotoPreview();
        _existingUserDocuments = Array.isArray(user.documents) ? user.documents : [];
        _selectedUserDocuments = [];
        renderUserDocumentList();

        if (user.photo) {
            try {
                const token = localStorage.getItem('authToken') || authToken || '';
                const photoResponse = await fetch(`${API_URL}/users/${user.id}/files/photo/${user.photo}`, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (photoResponse.ok) {
                    const blob = await photoResponse.blob();
                    _userPhotoPreviewUrl = URL.createObjectURL(blob);
                    document.getElementById('uPhotoPreviewWrap').innerHTML = `<img src="${_userPhotoPreviewUrl}" alt="Profile photo">`;
                    document.getElementById('uRemovePhotoBtn').style.display = 'inline-block';
                }
            } catch (photoError) {
                console.error('Error loading user photo:', photoError);
            }
        }

        document.getElementById('userModal').style.display = 'flex';
    } catch (error) {
        console.error('Error loading user:', error);
        showNotificationToast('Failed to load user details', 'error');
    }
}

async function deleteUser(userId, email) {
    if (!confirm(`Are you sure you want to delete user "${email}"?`)) return;
    if (!ensureAuth()) return;
    
    try {
        const { response, data } = await requestJson(`/users/${userId}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });

        if (!response.ok) throw new Error(data.error || 'Failed to delete user');
        
        alert('User deleted successfully');
        showView('userManagement');
        loadUsers();
    } catch (error) {
        console.error("Error deleting user:", error);
        alert('Failed to delete user');
    }
}

document.addEventListener('DOMContentLoaded', function() {
    const userForm = document.getElementById('userForm');
    if (userForm) {
        userForm.addEventListener('submit', handleSaveUser);
    }

    const userTabs = Array.from(document.querySelectorAll('#userForm .user-modal-tab'));
    userTabs.forEach(tab => tab.addEventListener('click', () => showUserFormTab(tab.dataset.userTab)));
    document.querySelector('#userForm .user-modal-tabs')?.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const activeIndex = userTabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
        const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? userTabs.length - 1
                : (activeIndex + (event.key === 'ArrowRight' ? 1 : -1) + userTabs.length) % userTabs.length;
        showUserFormTab(userTabs[nextIndex].dataset.userTab, true);
    });
    document.getElementById('applyReportsFilters')?.addEventListener('click', loadOperationalReports);
    document.getElementById('refreshActivityLog')?.addEventListener('click', loadActivityLog);
    document.getElementById('activityEntityFilter')?.addEventListener('change', loadActivityLog);
    document.getElementById('activityRecordFilter')?.addEventListener('keydown', event => {
        if (event.key === 'Enter') loadActivityLog();
    });

    document.getElementById('usersSearch')?.addEventListener('input', applyUserFilters);
    ['usersRoleFilter', 'usersStatusFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', applyUserFilters);
    });
    document.getElementById('usersClearFilters')?.addEventListener('click', () => {
        document.getElementById('usersSearch').value = '';
        document.getElementById('usersRoleFilter').value = '';
        document.getElementById('usersStatusFilter').value = '';
        applyUserFilters();
    });
});

async function handleSaveUser(e) {
    e.preventDefault();
    if (!ensureAuth()) return;

    const userForm = document.getElementById('userForm');
    const errorDiv = document.getElementById('userFormError');
    errorDiv.style.display = 'none';
    if (!userForm.checkValidity()) {
        const invalidField = userForm.querySelector(':invalid');
        const invalidPanel = invalidField?.closest('[data-user-tab-panel]');
        if (invalidField) {
            if (invalidPanel) showUserFormTab(invalidPanel.dataset.userTabPanel);
            invalidField.focus();
            invalidField.reportValidity();
        }
        return;
    }

    const firstName = document.getElementById('uFirstName').value.trim();
    const lastName = document.getElementById('uLastName').value.trim();
    const email = document.getElementById('uEmail').value.trim();
    const mobile = document.getElementById('uMobile').value.trim();
    const password = document.getElementById('uPassword').value;
    const passwordConfirm = document.getElementById('uPasswordConfirm').value;
    const role = document.getElementById('uRole').value;
    const active = document.getElementById('uActive').checked;
    const userId = userForm.dataset.userId;

    if (!userId && !password) {
        errorDiv.textContent = 'Password is required for new users.';
        errorDiv.style.display = 'block';
        return;
    }
    if (password && password !== passwordConfirm) {
        errorDiv.textContent = 'Passwords do not match.';
        errorDiv.style.display = 'block';
        return;
    }

    const fullname = lastName ? `${firstName} ${lastName}` : firstName;

    try {
        const method = userId ? 'PUT' : 'POST';
        const path = userId ? `/users/${userId}` : '/users';

        const formData = new FormData();
        formData.append('firstName', firstName);
        formData.append('lastName', lastName);
        formData.append('fullname', fullname);
        formData.append('email', email);
        formData.append('mobile', mobile ? `+63${mobile}` : '');
        formData.append('role', role);
        formData.append('eligibleForCorporateBookings', String(document.getElementById('uCorporate').checked));
        formData.append('region', document.getElementById('uRegion').value);
        formData.append('address', document.getElementById('uAddress').value.trim());
        formData.append('tin', document.getElementById('uTin').value.trim());
        formData.append('active', String(active));
        if (password) formData.append('password', password);
        if (userId && _removeExistingUserPhoto) formData.append('removePhoto', 'true');

        const photoFile = document.getElementById('uPhoto').files[0];
        if (photoFile) formData.append('photo', photoFile);
        _selectedUserDocuments.forEach(file => formData.append('documents', file));

        const { response, data } = await requestJson(path, {
            method,
            headers: getAuthHeadersForUpload(),
            body: formData
        });
        
        if (!response.ok) {
            errorDiv.textContent = data.error || 'Failed to save user';
            errorDiv.style.display = 'block';
            return;
        }
        
        showNotificationToast(userId ? 'User updated successfully' : 'User created successfully', 'success');
        closeUserModal();
        loadUsers();
    } catch (error) {
        console.error("Error saving user:", error);
        errorDiv.textContent = 'Network error. Please try again.';
        errorDiv.style.display = 'block';
    }
}

function initializeDashboard() {
    fetchStatusCounts();
    fetchBookings();
    showUserManagementIfAdmin();
    
    // Setup sidebar toggle
    const toggleBtn = document.getElementById('toggleBtn');
    if (toggleBtn) {
        toggleBtn.addEventListener('click', toggleSidebar);
    }
}

function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    if (sidebar) {
        const isCollapsed = sidebar.classList.toggle('collapsed');
        const toggleButton = document.getElementById('toggleBtn');
        toggleButton?.setAttribute('aria-expanded', String(!isCollapsed));
        toggleButton?.setAttribute('aria-label', isCollapsed ? 'Expand navigation' : 'Collapse navigation');
        if (isCollapsed) {
            document.getElementById('accountDropdown')?.classList.remove('active');
            const userProfile = document.querySelector('.sidebar .user-profile');
            userProfile?.setAttribute('aria-expanded', 'false');
            userProfile?.setAttribute('aria-label', 'Open profile menu');
        }
    }
}

// Mobile sidebar toggle
function toggleMobileSidebar() {
    const sidebar = document.getElementById('sidebar');
    const dashboardContainer = document.querySelector('.dashboard-container');
    
    if (sidebar) {
        const isOpen = sidebar.classList.toggle('active');
        const toggleButton = document.getElementById('toggleMobileBtn');
        toggleButton?.setAttribute('aria-expanded', String(isOpen));
        toggleButton?.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
        const icon = toggleButton?.querySelector('i');
        icon?.classList.toggle('fa-bars', !isOpen);
        icon?.classList.toggle('fa-xmark', isOpen);
    }
    
    // Close account dropdown when opening sidebar
    const accountDropdown = document.getElementById('accountDropdownMobile');
    if (accountDropdown) {
        accountDropdown.classList.remove('active');
    }
}

// Mobile account menu toggle
function toggleMobileAccountMenu() {
    const dropdown = document.getElementById('accountDropdownMobile');
    if (dropdown) {
        dropdown.classList.toggle('active');
    }
}

// Close mobile sidebar when clicking on a nav item
document.addEventListener('DOMContentLoaded', function() {
    const userProfile = document.querySelector('.sidebar .user-profile');
    const accountDropdown = document.getElementById('accountDropdown');
    userProfile?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleAccountMenu();
    });

    document.addEventListener('click', event => {
        if (!accountDropdown?.classList.contains('active')) return;
        if (userProfile?.contains(event.target) || accountDropdown.contains(event.target)) return;
        accountDropdown.classList.remove('active');
        userProfile?.setAttribute('aria-expanded', 'false');
        userProfile?.setAttribute('aria-label', 'Open profile menu');
    });

    const navItems = document.querySelectorAll('.sidebar .nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', function() {
            const sidebar = document.getElementById('sidebar');
            if (window.innerWidth < 768 && sidebar && !item.classList.contains('nav-item--dropdown')) {
                setTimeout(() => {
                    sidebar.classList.remove('active');
                    const toggleButton = document.getElementById('toggleMobileBtn');
                    toggleButton?.setAttribute('aria-expanded', 'false');
                    toggleButton?.setAttribute('aria-label', 'Open navigation');
                    toggleButton?.querySelector('i')?.classList.replace('fa-xmark', 'fa-bars');
                }, 100);
            }
        });
    });

    document.querySelectorAll('.sidebar .nav-submenu-item').forEach(item => {
        item.addEventListener('click', () => {
            if (window.innerWidth >= 768) return;
            setTimeout(() => {
                document.getElementById('sidebar')?.classList.remove('active');
                const toggleButton = document.getElementById('toggleMobileBtn');
                toggleButton?.setAttribute('aria-expanded', 'false');
                toggleButton?.setAttribute('aria-label', 'Open navigation');
                toggleButton?.querySelector('i')?.classList.replace('fa-xmark', 'fa-bars');
            }, 100);
        });
    });
});

// ========================================================
// VEHICLE MANAGEMENT FUNCTIONS
// ========================================================

let _vehicles = [];
let _vehicleApprovalRequests = [];
let _vehiclePage = 1;
const VEHICLES_PER_PAGE = 10;
const VEHICLE_UPLOAD_LIMIT = 10;
const VEHICLE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
const VEHICLE_UPLOAD_TYPES = {
    documents: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    exteriorPhotos: ['image/jpeg', 'image/png', 'image/webp'],
    interiorPhotos: ['image/jpeg', 'image/png', 'image/webp']
};
let _selectedVehicleFiles = { documents: [], exteriorPhotos: [], interiorPhotos: [] };
let _existingVehicleFiles = { documents: [], exteriorPhotos: [], interiorPhotos: [] };

function showVehicleFormTab(tabName, focusTab = false) {
    document.querySelectorAll('#vehicleFormTabs .user-modal-tab').forEach(tab => {
        const isActive = tab.dataset.vehicleTab === tabName;
        tab.setAttribute('aria-selected', String(isActive));
        tab.tabIndex = isActive ? 0 : -1;
        if (isActive && focusTab) tab.focus();
    });

    document.querySelectorAll('#vehicleForm [data-vehicle-tab-panel]').forEach(panel => {
        panel.hidden = panel.dataset.vehicleTabPanel !== tabName;
    });
}

function getVehicleFileName(file) {
    return file.originalName || file.originalname || file.filename || 'Vehicle file';
}

function renderVehicleUploads() {
    Object.keys(VEHICLE_UPLOAD_TYPES).forEach(kind => {
        const list = document.getElementById(`vehicle${kind[0].toUpperCase()}${kind.slice(1)}List`);
        const count = document.getElementById(`vehicle${kind[0].toUpperCase()}${kind.slice(1)}Count`);
        if (!list) return;

        const existing = _existingVehicleFiles[kind] || [];
        const selected = _selectedVehicleFiles[kind] || [];
        if (count) count.textContent = `${existing.length + selected.length}/${VEHICLE_UPLOAD_LIMIT}`;
        list.innerHTML = [
            ...existing.map(file => {
                const fileKind = file.category || kind;
                return `<li><span>${escapeUserMarkup(getVehicleFileName(file))}</span><button type="button" class="btn-secondary vehicle-upload-file-action" data-vehicle-existing-file="${escapeUserMarkup(fileKind)}" data-filename="${escapeUserMarkup(file.filename)}">View</button></li>`;
            }),
            ...selected.map((file, index) => {
                const size = file.size < 1024 * 1024
                    ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                    : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
                return `<li><span>${escapeUserMarkup(file.name)} <small>(${size})</small></span><button type="button" class="btn-secondary vehicle-upload-remove" data-vehicle-remove-file="${kind}" data-file-index="${index}" aria-label="Remove ${escapeUserMarkup(file.name)}">Remove</button></li>`;
            })
        ].join('');
    });
}

function resetVehicleUploadState(vehicle = null) {
    const normalizeFiles = files => (Array.isArray(files) ? files : [])
        .map(file => typeof file === 'string' ? { filename: file, originalName: file } : file)
        .filter(file => file && typeof file.filename === 'string');
    _selectedVehicleFiles = { documents: [], exteriorPhotos: [], interiorPhotos: [] };
    _existingVehicleFiles = {
        documents: normalizeFiles(vehicle?.documents),
        exteriorPhotos: normalizeFiles(vehicle?.exteriorPhotos),
        interiorPhotos: normalizeFiles(vehicle?.interiorPhotos)
    };
    if (vehicle?.photo && typeof vehicle.photo === 'string') {
        _existingVehicleFiles.exteriorPhotos.unshift({
            filename: vehicle.photo,
            originalName: 'Vehicle photo',
            category: 'photo'
        });
    }

    ['vehicleDocumentsInput', 'vehicleExteriorPhotosInput', 'vehicleInteriorPhotosInput'].forEach(id => {
        const input = document.getElementById(id);
        if (input) input.value = '';
    });
    renderVehicleUploads();
}

function resetVehicleFormState(vehicle = null) {
    showVehicleFormTab('details');
    const form = document.getElementById('vehicleForm');
    form?.querySelectorAll('[aria-invalid="true"]').forEach(control => control.removeAttribute('aria-invalid'));
    const error = document.getElementById('vehicleFormError');
    if (error) {
        error.hidden = true;
        error.textContent = '';
    }
    resetVehicleUploadState(vehicle);
}

function addVehicleFiles(kind, files) {
    if (!VEHICLE_UPLOAD_TYPES[kind]) return;
    const accepted = [];
    const invalidType = [];
    const oversized = [];
    for (const file of files) {
        if (!VEHICLE_UPLOAD_TYPES[kind].includes(file.type)) {
            invalidType.push(file.name);
        } else if (file.size > VEHICLE_UPLOAD_MAX_BYTES) {
            oversized.push(file.name);
        } else {
            accepted.push(file);
        }
    }

    const remaining = Math.max(
        0,
        VEHICLE_UPLOAD_LIMIT - _existingVehicleFiles[kind].length - _selectedVehicleFiles[kind].length
    );
    _selectedVehicleFiles[kind].push(...accepted.slice(0, remaining));
    renderVehicleUploads();

    const messages = [];
    if (invalidType.length) messages.push('Unsupported file type');
    if (oversized.length) messages.push('Files must be 5 MB or smaller');
    if (accepted.length > remaining) messages.push(`Only ${VEHICLE_UPLOAD_LIMIT} ${kind === 'documents' ? 'documents' : 'photos'} can be attached`);
    if (messages.length) showNotificationToast(`${messages.join('. ')}. Some files were not added.`, 'warning');
}

async function viewVehicleFile(vehicleId, kind, filename) {
    try {
        const response = await fetch(
            `${API_URL}/vehicles/${encodeURIComponent(vehicleId)}/files/${encodeURIComponent(kind)}/${encodeURIComponent(filename)}`,
            { headers: getAuthHeaders() }
        );
        if (!response.ok) throw new Error('Unable to open the vehicle file.');
        const objectUrl = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = objectUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (error) {
        console.error('Unable to open vehicle file:', error);
        showNotificationToast(error.message || 'Unable to open vehicle file.', 'error');
    }
}

async function loadVehicles() {
    if (!ensureAuth()) return;

    const isAffiliate = currentUser?.role === 'affiliate';
    const pageTitle = document.getElementById('vehiclePageTitle');
    const pageSubtitle = document.getElementById('vehiclePageSubtitle');
    const addButton = document.getElementById('addVehicleButton');
    if (pageTitle) pageTitle.textContent = isAffiliate ? 'My Vehicles' : 'Vehicles';
    if (pageSubtitle) {
        pageSubtitle.textContent = isAffiliate
            ? 'View approved vehicles and submit another vehicle for review.'
            : 'Manage vehicles, status, and affiliate ownership.';
    }
    if (addButton) addButton.innerHTML = isAffiliate
        ? '<i class="fa-solid fa-plus"></i> Submit Vehicle'
        : '<i class="fa-solid fa-plus"></i> Add Vehicle';

    try {
        const { response, data } = await requestJson('/vehicles', {
            headers: getAuthHeaders()
        });

        if (!response.ok) throw new Error(data.error || 'Failed to load vehicles');
        _vehicles = Array.isArray(data.vehicles) ? data.vehicles : [];
        _vehiclePage = 1;
        renderVehiclesTable();
    } catch (error) {
        console.error("Error loading vehicles:", error);
        alert(error.message || 'Failed to load vehicles');
    }
}

function renderVehiclesTable() {
    const tbody = document.getElementById('vehiclesTableBody');
    if (!tbody) return;

    const isAdmin = currentUser?.role === 'admin';
    const search = document.getElementById('vehiclesSearch')?.value.trim().toLowerCase() || '';
    const typeFilter = document.getElementById('vehiclesTypeFilter')?.value || '';
    const statusFilter = document.getElementById('vehiclesStatusFilter')?.value || '';
    const activeCount = _vehicles.filter(vehicle => ['Available', 'Rented'].includes(vehicle.status)).length;
    const inactiveCount = _vehicles.filter(vehicle => vehicle.status === 'Maintenance').length;
    const activeCountElement = document.getElementById('vehiclesActiveCount');
    const inactiveCountElement = document.getElementById('vehiclesInactiveCount');
    if (activeCountElement) activeCountElement.textContent = String(activeCount);
    if (inactiveCountElement) inactiveCountElement.textContent = String(inactiveCount);

    const filteredVehicles = _vehicles.filter(vehicle => {
        const searchable = [
            vehicle.plate, vehicle.make, vehicle.model, vehicle.type, vehicle.affiliateName
        ].join(' ').toLowerCase();
        return (!search || searchable.includes(search)) &&
            (!typeFilter || vehicle.type === typeFilter) &&
            (!statusFilter || vehicle.status === statusFilter);
    });
    const pageCount = Math.max(1, Math.ceil(filteredVehicles.length / VEHICLES_PER_PAGE));
    _vehiclePage = Math.min(_vehiclePage, pageCount);
    const pageVehicles = filteredVehicles.slice(
        (_vehiclePage - 1) * VEHICLES_PER_PAGE,
        _vehiclePage * VEHICLES_PER_PAGE
    );
    const emptyMessage = filteredVehicles.length
        ? 'No vehicles match these filters.'
        : (search || typeFilter || statusFilter ? 'No vehicles match these filters.' : 'No approved vehicles yet.');
    const statusClass = status => ({
        Available: 'is-available',
        Rented: 'is-rented',
        Maintenance: 'is-maintenance'
    }[status] || '');

    tbody.innerHTML = pageVehicles.length ? pageVehicles.map(vehicle => {
        const details = [
            vehicle.plate,
            `${vehicle.make || ''} ${vehicle.model || ''}`.trim(),
            vehicle.year,
            `${vehicle.seats || '—'} seats`,
            vehicle.transmission,
            vehicle.fuelType
        ].filter(Boolean).join(' · ');
        return `
            <tr>
                <td data-label="Affiliate Name">${escapeUserMarkup(vehicle.affiliateName || 'Company fleet')}</td>
                <td data-label="Details"><strong>${escapeUserMarkup(vehicle.make)} ${escapeUserMarkup(vehicle.model)}</strong><small>${escapeUserMarkup(details)}</small></td>
                <td data-label="Status"><span class="vehicle-status-badge ${statusClass(vehicle.status)}">${escapeUserMarkup(vehicle.status || 'Unknown')}</span></td>
                <td data-label="Vehicle Type">${escapeUserMarkup(vehicle.type || '—')}</td>
                <td data-label="Actions" class="vehicle-row-actions">
                    ${isAdmin ? `
                        <button type="button" class="btn-action btn-edit" data-vehicle-action="edit" data-vehicle-id="${escapeUserMarkup(vehicle.id)}" title="Edit vehicle" aria-label="Edit ${escapeUserMarkup(vehicle.plate)}"><i class="fa-solid fa-pencil" aria-hidden="true"></i></button>
                        <button type="button" class="btn-action btn-delete" data-vehicle-action="delete" data-vehicle-id="${escapeUserMarkup(vehicle.id)}" data-vehicle-plate="${escapeUserMarkup(vehicle.plate)}" title="Delete vehicle" aria-label="Delete ${escapeUserMarkup(vehicle.plate)}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                    ` : '<span class="vehicle-action-placeholder">—</span>'}
                </td>
            </tr>`;
    }).join('') : `<tr><td class="vehicle-empty-state" colspan="5">${emptyMessage}</td></tr>`;

    const pageInfo = document.getElementById('vehiclesPageInfo');
    if (pageInfo) {
        const firstItem = filteredVehicles.length ? ((_vehiclePage - 1) * VEHICLES_PER_PAGE) + 1 : 0;
        const lastItem = Math.min(_vehiclePage * VEHICLES_PER_PAGE, filteredVehicles.length);
        pageInfo.textContent = `Showing ${firstItem}-${lastItem} of ${filteredVehicles.length} vehicles`;
    }

    const pagination = document.getElementById('vehiclesPagination');
    if (pagination) {
        const buttons = [];
        if (pageCount > 1) {
            buttons.push(`<button type="button" class="dashboard-pagination-button btn-secondary" data-vehicle-page="${_vehiclePage - 1}" ${_vehiclePage === 1 ? 'disabled' : ''} aria-label="Previous page"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>`);
            for (let page = 1; page <= pageCount; page += 1) {
                buttons.push(`<button type="button" class="dashboard-pagination-button btn-secondary${page === _vehiclePage ? ' is-current' : ''}" data-vehicle-page="${page}" aria-current="${page === _vehiclePage ? 'page' : 'false'}">${page}</button>`);
            }
            buttons.push(`<button type="button" class="dashboard-pagination-button btn-secondary" data-vehicle-page="${_vehiclePage + 1}" ${_vehiclePage === pageCount ? 'disabled' : ''} aria-label="Next page"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>`);
        }
        pagination.innerHTML = buttons.join('');
    }

    tbody.onclick = event => {
        const button = event.target.closest('button[data-vehicle-action]');
        if (!button) return;
        if (button.dataset.vehicleAction === 'edit') editVehicle(button.dataset.vehicleId);
        if (button.dataset.vehicleAction === 'delete') deleteVehicle(button.dataset.vehicleId, button.dataset.vehiclePlate);
    };
    if (pagination) {
        pagination.onclick = event => {
            const button = event.target.closest('button[data-vehicle-page]');
            if (!button || button.disabled) return;
            _vehiclePage = Number(button.dataset.vehiclePage);
            renderVehiclesTable();
        };
    }
}

function clearVehicleFilters() {
    ['vehiclesSearch', 'vehiclesTypeFilter', 'vehiclesStatusFilter'].forEach(id => {
        const control = document.getElementById(id);
        if (control) control.value = '';
    });
    _vehiclePage = 1;
    renderVehiclesTable();
}

function openAddVehicleModal() {
    if (!['admin', 'affiliate'].includes(currentUser?.role)) return;
    showView('vehicleEdit');

    const view = document.getElementById('vehicleEditView');
    if (view) {
        view.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    const title = document.getElementById('vehicleModalTitle');
    const isAffiliate = currentUser.role === 'affiliate';
    if (title) title.textContent = isAffiliate ? 'Submit Vehicle for Approval' : 'Add New Vehicle';

    const editId = document.getElementById('vehicleEditId');
    if (editId) editId.value = '';

    const form = document.getElementById('vehicleForm');
    if (form) {
        form.reset();
        form.dataset.mode = isAffiliate ? 'request' : 'create';
    }
    resetVehicleFormState();
    const statusField = document.getElementById('vehicleStatusField');
    const statusInput = document.getElementById('vehicleStatus');
    const saveButton = document.getElementById('vehicleSaveBtn');
    if (statusField) statusField.hidden = isAffiliate;
    if (statusInput) statusInput.required = !isAffiliate;
    if (saveButton) saveButton.textContent = isAffiliate ? 'Submit for Approval' : 'Save Vehicle';
}

function closeVehicleModal() {
    const form = document.getElementById('vehicleForm');
    if (form) {
        form.reset();
        form.dataset.mode = 'create';
    }
    resetVehicleFormState();

    const title = document.getElementById('vehicleModalTitle');
    if (title) title.textContent = 'Vehicle';

    const editId = document.getElementById('vehicleEditId');
    if (editId) editId.value = '';

    const statusField = document.getElementById('vehicleStatusField');
    const statusInput = document.getElementById('vehicleStatus');
    const saveButton = document.getElementById('vehicleSaveBtn');
    const isAffiliate = currentUser?.role === 'affiliate';
    if (statusField) statusField.hidden = isAffiliate;
    if (statusInput) statusInput.required = !isAffiliate;
    if (saveButton) saveButton.textContent = isAffiliate ? 'Submit for Approval' : 'Save Vehicle';

    showView('vehicleManagement');
    loadVehicles();
}

async function handleSaveVehicle(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!ensureAuth()) return;

    const form = document.getElementById('vehicleForm');
    if (!form) return;
    form.querySelectorAll('[aria-invalid="true"]').forEach(control => control.removeAttribute('aria-invalid'));
    const invalidFields = Array.from(form.querySelectorAll('input, select, textarea'))
        .filter(control => control.willValidate && !control.validity.valid);
    if (invalidFields.length) {
        invalidFields.forEach(control => control.setAttribute('aria-invalid', 'true'));
        const invalidField = invalidFields[0];
        const invalidPanel = invalidField.closest('[data-vehicle-tab-panel]');
        if (invalidPanel) showVehicleFormTab(invalidPanel.dataset.vehicleTabPanel);
        const error = document.getElementById('vehicleFormError');
        if (error) {
            error.textContent = 'Please complete the highlighted fields before saving.';
            error.hidden = false;
        }
        invalidField.focus();
        invalidField.reportValidity();
        return;
    }

    const vehicleId = document.getElementById('vehicleEditId').value;
    const plate = document.getElementById('vehiclePlate').value.trim();
    const make = document.getElementById('vehicleMake').value.trim();
    const model = document.getElementById('vehicleModel').value.trim();
    const year = Number(document.getElementById('vehicleYear').value);
    const type = document.getElementById('vehicleType').value;
    const color = document.getElementById('vehicleColor').value.trim();
    const seats = Number(document.getElementById('vehicleSeats').value);
    const transmission = document.getElementById('vehicleTransmission').value;
    const fuelType = document.getElementById('vehicleFuelType').value;
    const isAffiliate = currentUser?.role === 'affiliate';
    if (isAffiliate && vehicleId) return;
    const status = isAffiliate ? '' : document.getElementById('vehicleStatus').value;
    
    try {
        const method = isAffiliate ? 'POST' : vehicleId ? 'PUT' : 'POST';
        const path = isAffiliate
            ? '/vehicle-approval-requests'
            : vehicleId ? `/vehicles/${vehicleId}` : '/vehicles';

        const formData = new FormData();
        Object.entries({
            plate, make, model, year, type, color, seats, transmission, fuelType,
            status: isAffiliate ? '' : document.getElementById('vehicleStatus').value,
            orCrExpiryDate: document.getElementById('vehicleOrCrExpiryDate').value,
            insuranceProvider: document.getElementById('vehicleInsuranceProvider').value.trim(),
            insurancePolicyNumber: document.getElementById('vehicleInsurancePolicyNumber').value.trim(),
            insuranceExpiryDate: document.getElementById('vehicleInsuranceExpiryDate').value,
            odometerReading: document.getElementById('vehicleOdometerReading').value,
            nextPmsDate: document.getElementById('vehicleNextPmsDate').value,
            gpsTrackerId: document.getElementById('vehicleGpsTrackerId').value.trim()
        }).forEach(([key, value]) => formData.append(key, value));
        Object.entries(_selectedVehicleFiles).forEach(([kind, files]) => {
            files.forEach(file => formData.append(kind, file));
        });

        const { response, data } = await requestJson(path, {
            method,
            headers: getAuthHeadersForUpload(),
            body: formData
        });

        if (!response.ok) {
            alert(data.error || 'Failed to save vehicle');
            return;
        }
        
        alert(isAffiliate
            ? 'Vehicle submitted for approval.'
            : vehicleId ? 'Vehicle updated successfully' : 'Vehicle added successfully');
        form.reset();
        resetVehicleFormState();
        if (isAffiliate) {
            showView('vehicleApproval');
            loadVehicleApprovalRequests();
        } else {
            showView('vehicleManagement');
            loadVehicles();
        }
    } catch (error) {
        console.error("Error saving vehicle:", error);
        alert('Network error. Please try again.');
    }
}

async function editVehicle(vehicleId) {
    if (currentUser?.role !== 'admin') return;
    try {
        const { response, data } = await requestJson('/vehicles', {
            headers: getAuthHeaders()
        });

        if (!response.ok) throw new Error(data.error || 'Failed to load vehicles');
        const vehicle = data.vehicles.find(v => v.id === vehicleId);
        
        if (!vehicle) {
            alert('Vehicle not found');
            return;
        }
        
        showView('vehicleEdit');

        const view = document.getElementById('vehicleEditView');
        if (view) {
            view.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        const title = document.getElementById('vehicleModalTitle');
        if (title) title.textContent = 'Edit Vehicle';
        const statusField = document.getElementById('vehicleStatusField');
        const statusInput = document.getElementById('vehicleStatus');
        const saveButton = document.getElementById('vehicleSaveBtn');
        if (statusField) statusField.hidden = false;
        if (statusInput) statusInput.required = true;
        if (saveButton) saveButton.textContent = 'Save Vehicle';

        const form = document.getElementById('vehicleForm');
        if (form) {
            form.reset();
            form.dataset.mode = 'edit';
        }

        resetVehicleFormState(vehicle);
        document.getElementById('vehicleEditId').value = vehicle.id;
        document.getElementById('vehiclePlate').value = vehicle.plate;
        document.getElementById('vehicleMake').value = vehicle.make;
        document.getElementById('vehicleModel').value = vehicle.model;
        document.getElementById('vehicleYear').value = vehicle.year;
        document.getElementById('vehicleType').value = vehicle.type;
        document.getElementById('vehicleColor').value = vehicle.color;
        document.getElementById('vehicleSeats').value = vehicle.seats;
        document.getElementById('vehicleTransmission').value = vehicle.transmission;
        document.getElementById('vehicleFuelType').value = vehicle.fuelType;
        document.getElementById('vehicleStatus').value = vehicle.status;
        document.getElementById('vehicleOrCrExpiryDate').value = vehicle.orCrExpiryDate || '';
        document.getElementById('vehicleInsuranceProvider').value = vehicle.insuranceProvider || '';
        document.getElementById('vehicleInsurancePolicyNumber').value = vehicle.insurancePolicyNumber || '';
        document.getElementById('vehicleInsuranceExpiryDate').value = vehicle.insuranceExpiryDate || '';
        document.getElementById('vehicleOdometerReading').value = vehicle.odometerReading ?? '';
        document.getElementById('vehicleNextPmsDate').value = vehicle.nextPmsDate || '';
        document.getElementById('vehicleGpsTrackerId').value = vehicle.gpsTrackerId || '';
    } catch (error) {
        console.error("Error loading vehicle:", error);
        alert('Failed to load vehicle details');
    }
}

async function deleteVehicle(vehicleId, plate) {
    if (currentUser?.role !== 'admin') return;
    if (!confirm(`Are you sure you want to delete vehicle "${plate}"?`)) return;
    if (!ensureAuth()) return;
    
    try {
        const { response, data } = await requestJson(`/vehicles/${vehicleId}`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });

        if (!response.ok) throw new Error(data.error || 'Failed to delete vehicle');
        
        alert('Vehicle deleted successfully');
        loadVehicles();
    } catch (error) {
        console.error("Error deleting vehicle:", error);
        alert('Failed to delete vehicle');
    }
}

function toggleFleetSubmenu(event) {
    toggleSidebarSubmenu(event, 'fleetSubmenu');
}

function openFleetTab(viewType) {
    if (!['admin', 'affiliate'].includes(currentUser?.role)) return;
    showView(viewType);
    const submenu = document.getElementById('fleetSubmenu');
    const fleetButton = document.getElementById('fleetNavItem');
    if (submenu) {
        submenu.classList.remove('is-open');
        submenu.classList.add('hidden');
        submenu.style.display = 'none';
    }
    if (fleetButton) {
        fleetButton.setAttribute('aria-expanded', 'false');
        fleetButton.querySelector('.nav-item-chevron')?.classList.remove('is-open');
    }
    if (viewType === 'vehicleManagement') loadVehicles();
    if (viewType === 'vehicleApproval') loadVehicleApprovalRequests();
}

async function loadVehicleApprovalRequests() {
    if (!ensureAuth()) return;
    try {
        const { response, data } = await requestJson('/vehicle-approval-requests', {
            headers: getAuthHeaders()
        });
        if (!response.ok) throw new Error(data.error || 'Failed to load vehicle approval requests');
        _vehicleApprovalRequests = Array.isArray(data.requests) ? data.requests : [];
        renderVehicleApprovalRequests();
    } catch (error) {
        console.error('Error loading vehicle approval requests:', error);
        alert(error.message || 'Failed to load vehicle approval requests');
    }
}

function renderVehicleApprovalRequests() {
    const tbody = document.getElementById('vehicleApprovalTableBody');
    if (!tbody) return;

    const counts = {
        Pending: _vehicleApprovalRequests.filter(request => request.status === 'Pending').length,
        Approved: _vehicleApprovalRequests.filter(request => request.status === 'Approved').length,
        Rejected: _vehicleApprovalRequests.filter(request => request.status === 'Rejected').length
    };
    Object.entries(counts).forEach(([status, count]) => {
        const countElement = document.getElementById(`vehicleRequests${status}Count`);
        if (countElement) countElement.textContent = String(count);
    });

    const search = document.getElementById('vehicleApprovalSearch')?.value.trim().toLowerCase() || '';
    const statusFilter = document.getElementById('vehicleApprovalStatusFilter')?.value || '';
    const isAdmin = currentUser?.role === 'admin';
    const subtitle = document.getElementById('vehicleApprovalSubtitle');
    if (subtitle) {
        subtitle.textContent = isAdmin
            ? 'Review affiliate vehicle submissions and requested updates before applying them to the fleet.'
            : 'Track the review status of your vehicle submissions and updates.';
    }
    const filteredRequests = _vehicleApprovalRequests.filter(request => {
        const searchable = [
            request.affiliateName, request.plate, request.make, request.model, request.type
        ].join(' ').toLowerCase();
        return (!search || searchable.includes(search)) &&
            (!statusFilter || request.status === statusFilter);
    });
    const statusClass = status => ({
        Pending: 'is-pending',
        Approved: 'is-available',
        Rejected: 'is-maintenance'
    }[status] || '');
    const formatDate = value => {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
    };

    tbody.innerHTML = filteredRequests.length ? filteredRequests.map(request => {
        const files = [
            ...(request.photo ? [{ type: 'photo', filename: request.photo, label: 'Vehicle photo' }] : []),
            ...(request.documents || []).map((file, index) => ({ type: 'documents', filename: file.filename, label: `Document ${index + 1}` })),
            ...(request.exteriorPhotos || []).map((file, index) => ({ type: 'exteriorPhotos', filename: file.filename, label: `Exterior ${index + 1}` })),
            ...(request.interiorPhotos || []).map((file, index) => ({ type: 'interiorPhotos', filename: file.filename, label: `Interior ${index + 1}` }))
        ];
        return `
            <tr>
                <td data-label="Affiliate Name">${escapeUserMarkup(request.affiliateName || 'Affiliate')}</td>
                <td data-label="Vehicle"><strong>${escapeUserMarkup(request.make)} ${escapeUserMarkup(request.model)}</strong><small>${escapeUserMarkup(request.plate)} · ${escapeUserMarkup(request.year)}${request.dailyRate !== undefined ? ` · ${formatMoney(request.dailyRate)}/day` : ''}${request.isVehicleUpdate ? ' · Update request' : ''}</small></td>
                <td data-label="Vehicle Type">${escapeUserMarkup(request.type || '—')}</td>
                <td data-label="Status"><span class="vehicle-status-badge ${statusClass(request.status)}">${escapeUserMarkup(request.status || 'Unknown')}</span></td>
                <td data-label="Submitted">${escapeUserMarkup(formatDate(request.submittedAt))}</td>
                <td data-label="Documents">
                    ${files.map(file => `<button type="button" class="btn-secondary" data-approval-file="${file.type}" data-request-id="${escapeUserMarkup(request.id)}" data-filename="${escapeUserMarkup(file.filename)}">${file.label}</button>`).join('')}
                    ${files.length ? '' : '—'}
                </td>
                <td data-label="Review Note">${escapeUserMarkup(request.reviewNote || '—')}</td>
                <td data-label="Actions" class="vehicle-row-actions">
                    ${isAdmin && request.status === 'Pending' ? `
                        <button type="button" data-request-action="Approved" data-request-id="${escapeUserMarkup(request.id)}" class="btn-action btn-approve vehicle-approve-action" title="${request.isVehicleUpdate ? 'Approve vehicle changes' : 'Approve vehicle'}" aria-label="${request.isVehicleUpdate ? 'Approve changes for' : 'Approve'} ${escapeUserMarkup(request.plate || request.make || 'vehicle')}"><i class="fa-solid fa-check" aria-hidden="true"></i></button>
                        <button type="button" data-request-action="Rejected" data-request-id="${escapeUserMarkup(request.id)}" class="btn-action btn-delete vehicle-reject-action" title="Reject vehicle" aria-label="Reject ${escapeUserMarkup(request.plate || request.make || 'vehicle')}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    ` : '<span class="vehicle-action-placeholder">—</span>'}
                </td>
            </tr>`;
    }).join('') : `<tr><td class="vehicle-empty-state" colspan="8">${search || statusFilter ? 'No requests match these filters.' : 'No vehicle approval requests yet.'}</td></tr>`;

    tbody.onclick = event => {
        const fileButton = event.target.closest('button[data-approval-file]');
        if (fileButton) {
            viewVehicleApprovalFile(fileButton.dataset.requestId, fileButton.dataset.approvalFile, fileButton.dataset.filename);
            return;
        }
        const button = event.target.closest('button[data-request-action]');
        if (button) reviewVehicleRequest(button.dataset.requestId, button.dataset.requestAction);
    };
}

async function viewVehicleApprovalFile(requestId, type, filename) {
    try {
        const response = await fetch(
            `${API_URL}/vehicle-approval-requests/${encodeURIComponent(requestId)}/files/${type}/${encodeURIComponent(filename)}`,
            { headers: getAuthHeaders() }
        );
        if (!response.ok) throw new Error('Unable to open the submitted vehicle file.');
        const objectUrl = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = objectUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (error) {
        console.error('Unable to open vehicle approval file:', error);
        showNotificationToast(error.message || 'Unable to open vehicle file.', 'error');
    }
}

async function reviewVehicleRequest(requestId, decision) {
    if (currentUser?.role !== 'admin') return;
    let reviewNote = '';
    if (decision === 'Approved') {
        const request = _vehicleApprovalRequests.find(item => item.id === requestId);
        const promptMessage = request?.isVehicleUpdate
            ? 'Approve these changes to the existing vehicle?'
            : 'Approve this vehicle and add it to the fleet?';
        if (!confirm(promptMessage)) return;
    } else {
        reviewNote = prompt('Optional reason for rejection:');
        if (reviewNote === null) return;
    }

    try {
        const { response, data } = await requestJson(`/vehicle-approval-requests/${encodeURIComponent(requestId)}`, {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify({ decision, reviewNote })
        });
        if (!response.ok) throw new Error(data.error || 'Failed to review vehicle request');
        alert(decision === 'Approved' ? 'Vehicle approved and added to the fleet.' : 'Vehicle request rejected.');
        await loadVehicleApprovalRequests();
    } catch (error) {
        console.error('Error reviewing vehicle approval request:', error);
        alert(error.message || 'Failed to review vehicle request');
    }
}

function clearVehicleApprovalFilters() {
    ['vehicleApprovalSearch', 'vehicleApprovalStatusFilter'].forEach(id => {
        const control = document.getElementById(id);
        if (control) control.value = '';
    });
    renderVehicleApprovalRequests();
}

document.addEventListener('DOMContentLoaded', function() {
    const vehicleForm = document.getElementById('vehicleForm');
    if (vehicleForm) {
        vehicleForm.addEventListener('submit', handleSaveVehicle);
        const clearInvalidField = event => {
            const control = event.target;
            if (control?.validity?.valid) control.removeAttribute('aria-invalid');
            if (vehicleForm.checkValidity()) {
                const error = document.getElementById('vehicleFormError');
                if (error) {
                    error.hidden = true;
                    error.textContent = '';
                }
            }
        };
        vehicleForm.addEventListener('input', clearInvalidField);
        vehicleForm.addEventListener('change', clearInvalidField);
        vehicleForm.addEventListener('click', event => {
            const removeButton = event.target.closest('button[data-vehicle-remove-file]');
            if (removeButton) {
                const kind = removeButton.dataset.vehicleRemoveFile;
                const index = Number(removeButton.dataset.fileIndex);
                if (Array.isArray(_selectedVehicleFiles[kind])) {
                    _selectedVehicleFiles[kind].splice(index, 1);
                    renderVehicleUploads();
                }
                return;
            }
            const viewButton = event.target.closest('button[data-vehicle-existing-file]');
            if (viewButton) {
                viewVehicleFile(
                    document.getElementById('vehicleEditId').value,
                    viewButton.dataset.vehicleExistingFile,
                    viewButton.dataset.filename
                );
            }
        });
    }

    const vehicleTabs = Array.from(document.querySelectorAll('#vehicleFormTabs .user-modal-tab'));
    vehicleTabs.forEach(tab => tab.addEventListener('click', () => showVehicleFormTab(tab.dataset.vehicleTab)));
    document.getElementById('vehicleFormTabs')?.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const activeIndex = vehicleTabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
        const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? vehicleTabs.length - 1
                : (activeIndex + (event.key === 'ArrowRight' ? 1 : -1) + vehicleTabs.length) % vehicleTabs.length;
        showVehicleFormTab(vehicleTabs[nextIndex].dataset.vehicleTab, true);
    });

    [
        ['vehicleDocumentsInput', 'documents'],
        ['vehicleExteriorPhotosInput', 'exteriorPhotos'],
        ['vehicleInteriorPhotosInput', 'interiorPhotos']
    ].forEach(([inputId, kind]) => {
        document.getElementById(inputId)?.addEventListener('change', event => {
            addVehicleFiles(kind, Array.from(event.currentTarget.files || []));
            event.currentTarget.value = '';
        });
    });

    document.querySelectorAll('.vehicle-upload-dropzone').forEach(dropzone => {
        dropzone.addEventListener('dragover', event => {
            event.preventDefault();
            dropzone.classList.add('is-dragging');
        });
        dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragging'));
        dropzone.addEventListener('drop', event => {
            event.preventDefault();
            dropzone.classList.remove('is-dragging');
            addVehicleFiles(dropzone.dataset.vehicleUploadType, Array.from(event.dataTransfer?.files || []));
        });
    });

    document.getElementById('vehiclesSearch')?.addEventListener('input', () => {
        _vehiclePage = 1;
        renderVehiclesTable();
    });
    ['vehiclesTypeFilter', 'vehiclesStatusFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
            _vehiclePage = 1;
            renderVehiclesTable();
        });
    });
    document.getElementById('vehicleApprovalSearch')?.addEventListener('input', renderVehicleApprovalRequests);
    document.getElementById('vehicleApprovalStatusFilter')?.addEventListener('change', renderVehicleApprovalRequests);
});
// ========================================================
// RATES MANAGEMENT
// ========================================================

let _currentRates = null;
let _ratesTablesRendered = false;
let _activeRatesTab = 'airport';
let _editingAddOnId = null;
let _airportRouteDrag = null;
let _airportRouteDragTimer = null;
let _keyboardAirportRouteId = null;
let _airportRouteSortBound = false;
let _feeRowDrag = null;
let _feeRowDragTimer = null;
let _keyboardFeeRowId = null;
let _feeRowSortBound = false;
let _airportRatesSuggestionsBound = false;
let _airportProvinceFilter = '';
const SELF_DRIVE_VEHICLE_TYPES = ['Sedan', 'MPV', 'Electric MPV'];
const SELF_DRIVE_DURATION_TIERS = [
    { id: '0-1', label: '0-1 days', minDays: 0, maxDays: 1 },
    { id: '2-6', label: '2-6 days', minDays: 2, maxDays: 6 },
    { id: '7-13', label: '7-13 days', minDays: 7, maxDays: 13 },
    { id: '14-20', label: '14-20 days', minDays: 14, maxDays: 20 },
    { id: '21-29', label: '21-29 days', minDays: 21, maxDays: 29 },
    { id: '30+', label: '30+ days', minDays: 30, maxDays: null }
];
const SELF_DRIVE_DEFAULT_AREA = 'All Areas';
let _editingSelfDriveRateId = null;
let _selfDriveRateFilters = { vehicleType: '', durationTier: '', area: '' };

function getSelfDriveDurationTierForDays(days) {
    const rentalDays = Number(days);
    if (!Number.isFinite(rentalDays) || rentalDays < 1) return null;
    return SELF_DRIVE_DURATION_TIERS.find(tier =>
        rentalDays >= tier.minDays && (tier.maxDays === null || rentalDays <= tier.maxDays)
    ) || null;
}

function getSelfDriveDurationTier(row) {
    const tierValue = String(row?.durationTier || row?.durationTierId || row?.tier || '').trim().toLowerCase();
    const tier = SELF_DRIVE_DURATION_TIERS.find(item =>
        item.id === tierValue || item.label.toLowerCase() === tierValue
    );
    if (tier) return tier;

    const minDays = Number(row?.minDays);
    const maxDays = row?.maxDays === null || row?.maxDays === undefined || row?.maxDays === ''
        ? null
        : Number(row.maxDays);
    return SELF_DRIVE_DURATION_TIERS.find(item =>
        Number.isFinite(minDays) &&
        item.minDays === minDays &&
        item.maxDays === maxDays
    ) || null;
}

function normalizeSelfDriveTierRates(rates) {
    const selfDrive = Array.isArray(rates.selfDrive) ? rates.selfDrive : [];
    const overtimeRates = Array.isArray(rates.overtimeRates) ? rates.overtimeRates : [];
    rates.selfDrive = selfDrive.flatMap((row, index) => {
        const type = String(row.type || row.vehicleType || row.category || '').trim();
        const tier = getSelfDriveDurationTier(row) || SELF_DRIVE_DURATION_TIERS[0];
        const configuredOvertime = overtimeRates.find(rate =>
            normalizeRouteCompareText(rate.vehicleType) === normalizeRouteCompareText(type)
        )?.hourlyRate;
        const overtimeRate = row.overtimeRate ?? configuredOvertime ?? 0;
        const isLegacyFlatRate = !row.durationTier && !row.durationTierId && !row.tier &&
            row.minDays === undefined && row.maxDays === undefined;
        const rowId = row.id || `self-drive-${index + 1}`;
        const rowTiers = isLegacyFlatRate ? SELF_DRIVE_DURATION_TIERS : [tier];
        return rowTiers.map((rowTier, tierIndex) => ({
            ...row,
            id: tierIndex === 0 ? rowId : `${rowId}-${rowTier.id.replace('+', 'plus')}`,
            type,
            durationTier: rowTier.id,
            minDays: rowTier.minDays,
            maxDays: rowTier.maxDays,
            area: String(row.area || row.region || SELF_DRIVE_DEFAULT_AREA).trim(),
            dailyRate: Number(row.dailyRate) || 0,
            overtimeRate: Number(overtimeRate) || 0
        }));
    });
    return rates.selfDrive;
}

function normalizeOvertimeRateConfigs(rates) {
    const selfDrive = Array.isArray(rates.selfDrive) ? rates.selfDrive : [];
    const currentRates = Array.isArray(rates.overtimeRates) ? rates.overtimeRates : [];
    const vehicleTypes = Array.from(new Set([
        ...SELF_DRIVE_VEHICLE_TYPES,
        ...selfDrive.map(row => String(row.type || '').trim()).filter(Boolean)
    ]));

    return vehicleTypes.map(vehicleType => {
        const existing = currentRates.find(row =>
            String(row.vehicleType || '').trim().toLowerCase() === vehicleType.toLowerCase()
        );
        const legacyRate = selfDrive.find(row =>
            String(row.type || '').trim().toLowerCase() === vehicleType.toLowerCase()
        )?.overtimeRate;
        return {
            id: existing?.id || `overtime-${vehicleType.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            vehicleType,
            hourlyRate: Number(existing?.hourlyRate ?? legacyRate) || 0,
            fullDayAfterHours: existing?.fullDayAfterHours ?? null
        };
    });
}

function syncSelfDriveOvertimeRates(rates) {
    const overtimeRates = Array.isArray(rates.overtimeRates) ? rates.overtimeRates : [];
    (rates.selfDrive || []).forEach(row => {
        const matchingRate = overtimeRates.find(item =>
            String(item.vehicleType || '').trim().toLowerCase() === String(row.type || '').trim().toLowerCase()
        );
        if (row.overtimeRate === undefined && matchingRate) row.overtimeRate = Number(matchingRate.hourlyRate) || 0;
    });
}

// Keep dashboard destination choices aligned to the airport frontend picker.
const FRONTEND_AIRPORT_DESTINATIONS = {
    'Albay': ['Legazpi', 'Daraga', 'Tabaco', 'Sto. Domingo', 'Ligao', 'Polangui', 'Guinobatan', 'Bacacay'],
    'Sorsogon': ['Sorsogon City', 'Pilar', 'Bulan', 'Gubat', 'Bacon', 'Irosin', 'Donsol'],
    'Camarines Sur': ['Naga', 'Iriga City', 'Pili', 'Nabua', 'Libmanan', 'Sipocot', 'Baao']
};

const AIRPORT_DEFAULT_SEDAN_BY_ROUTE = {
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

const AIRPORT_DEFAULT_SEDAN_FALLBACK = 1800;

function normalizeRouteCompareText(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

function isSupportedAirportProvince(province) {
    const provinceKey = normalizeTitleCase(province);
    return Object.prototype.hasOwnProperty.call(FRONTEND_AIRPORT_DESTINATIONS, provinceKey);
}

function isSupportedAirportDestination(province, destination) {
    const provinceKey = normalizeTitleCase(province);
    const allowedDestinations = FRONTEND_AIRPORT_DESTINATIONS[provinceKey] || [];
    if (!allowedDestinations.length) return false;

    const normalizedDestination = normalizeRouteCompareText(destination);
    return allowedDestinations.some((item) => {
        const normalizedAllowed = normalizeRouteCompareText(item);
        return normalizedAllowed === normalizedDestination ||
            normalizedAllowed.includes(normalizedDestination) ||
            normalizedDestination.includes(normalizedAllowed);
    });
}

async function loadRates() {
    const { response, data } = await requestWithFallback('/rates', {
        headers: getAuthHeaders()
    });
    if (!response.ok) {
        showRatesStatus('Failed to load rates.', 'error');
        return;
    }
    _currentRates = data.rates || {};
    _currentRates.airportTransfers = Array.isArray(_currentRates.airportTransfers) ? _currentRates.airportTransfers : [];
    _currentRates.withDriver = Array.isArray(_currentRates.withDriver) ? _currentRates.withDriver : [];
    _currentRates.selfDrive = Array.isArray(_currentRates.selfDrive) ? _currentRates.selfDrive : [];
    _currentRates.inboundOutbound = Array.isArray(_currentRates.inboundOutbound) ? _currentRates.inboundOutbound : [];
    _currentRates.selfDriveDelivery = Array.isArray(_currentRates.selfDriveDelivery) ? _currentRates.selfDriveDelivery : [];
    _currentRates.selfDriveReturn = Array.isArray(_currentRates.selfDriveReturn) ? _currentRates.selfDriveReturn : [];
    _currentRates.selfDriveDiscountRules = Array.isArray(_currentRates.selfDriveDiscountRules) ? _currentRates.selfDriveDiscountRules : [];
    _currentRates.overtimeRates = normalizeOvertimeRateConfigs(_currentRates);
    normalizeSelfDriveTierRates(_currentRates);
    syncSelfDriveOvertimeRates(_currentRates);
    _currentRates.addOns = Array.isArray(_currentRates.addOns) ? _currentRates.addOns : [];
    _editingAddOnId = null;
    initializeAirportRatesSuggestions();
    renderRatesTables(_currentRates);
    renderInboundOutboundProvinceOptions(_currentRates);
    switchRatesTab(_activeRatesTab);
}

function normalizeTitleCase(text) {
    return String(text || '')
        .trim()
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

function toLowerTrim(value) {
    return String(value || '').trim().toLowerCase();
}

function getDefaultAirportSedanRate(province, destination) {
    const key = `${normalizeTitleCase(province)}|${normalizeTitleCase(destination)}`;
    return AIRPORT_DEFAULT_SEDAN_BY_ROUTE[key] || AIRPORT_DEFAULT_SEDAN_FALLBACK;
}

function getAirportSuggestionMapFromData() {
    const map = {};

    Object.entries(FRONTEND_AIRPORT_DESTINATIONS).forEach(([province, cities]) => {
        map[province] = [...new Set(cities)];
    });

    if (_currentRates?.airportTransfers) {
        _currentRates.airportTransfers.forEach((row) => {
            const province = normalizeTitleCase(row.province);
            const destination = normalizeTitleCase(row.destination);
            if (!province || !destination) return;
            if (!map[province]) map[province] = [];
            if (!map[province].includes(destination)) map[province].push(destination);
        });
    }

    return map;
}

function renderProvinceOptions(suggestionMap) {
    const datalist = document.getElementById('rateProvinceList');
    if (!datalist) return;
    const provinces = Object.keys(suggestionMap).sort((a, b) => a.localeCompare(b));
    datalist.innerHTML = provinces.map((province) => `<option value="${province}"></option>`).join('');
}

function renderDestinationOptions(suggestionMap, selectedProvince) {
    const datalist = document.getElementById('rateDestinationList');
    if (!datalist) return;

    const provinceKey = normalizeTitleCase(selectedProvince);
    const cities = suggestionMap[provinceKey] || [];
    const uniqueCities = Array.from(new Set(cities)).sort((a, b) => a.localeCompare(b));
    datalist.innerHTML = uniqueCities.map((city) => `<option value="${city}"></option>`).join('');
}

function getAirportProvinceFilterValue() {
    const quickProvince = document.getElementById('rateProvinceQuick');
    return normalizeTitleCase(quickProvince?.value || _airportProvinceFilter || '');
}

function getInboundOutboundProvinceFilterValue() {
    const quickProvince = document.getElementById('ibRateProvinceQuick');
    return normalizeTitleCase(quickProvince?.value || '');
}

function initializeAirportRatesSuggestions() {
    const provinceEl = document.getElementById('rateProvince');
    const destinationEl = document.getElementById('rateDestination');
    const provinceQuickEl = document.getElementById('rateProvinceQuick');
    if (!provinceEl || !destinationEl) return;

    const refreshSuggestions = () => {
        const suggestionMap = getAirportSuggestionMapFromData();
        renderProvinceOptions(suggestionMap);
        renderDestinationOptions(suggestionMap, provinceEl.value);

        if (provinceQuickEl) {
            const rateProvinces = Array.from(new Set((_currentRates?.airportTransfers || []).map((row) => normalizeTitleCase(row.province)).filter(Boolean)));
            const provinces = Array.from(new Set([...Object.keys(suggestionMap), ...rateProvinces])).sort((a, b) => a.localeCompare(b));
            provinceQuickEl.innerHTML = ['<option value="">All Provinces</option>', ...provinces.map((p) => `<option value="${p}">${p}</option>`)].join('');

            const activeFilter = normalizeTitleCase(_airportProvinceFilter || provinceQuickEl.value || '');
            if (activeFilter && provinces.includes(activeFilter)) {
                provinceQuickEl.value = activeFilter;
                _airportProvinceFilter = activeFilter;
            } else {
                provinceQuickEl.value = '';
                _airportProvinceFilter = '';
            }
        }

        _airportProvinceFilter = getAirportProvinceFilterValue();
    };

    refreshSuggestions();

    if (_airportRatesSuggestionsBound) return;

    provinceEl.addEventListener('input', refreshSuggestions);
    provinceEl.addEventListener('change', refreshSuggestions);
    provinceEl.addEventListener('blur', () => {
        provinceEl.value = normalizeTitleCase(provinceEl.value);
        refreshSuggestions();
    });
    destinationEl.addEventListener('blur', () => {
        destinationEl.value = normalizeTitleCase(destinationEl.value);
    });

    if (provinceQuickEl) {
        provinceQuickEl.addEventListener('change', () => {
            _airportProvinceFilter = normalizeTitleCase(provinceQuickEl.value || '');
            renderRatesTables(_currentRates || {});
        });
    }

    _airportRatesSuggestionsBound = true;
}

function renderInboundOutboundProvinceOptions(rates) {
    const quickProvince = document.getElementById('ibRateProvinceQuick');
    if (!quickProvince || !rates || !rates.inboundOutbound) return;

    const provinces = Array.from(new Set(rates.inboundOutbound.map((row) => normalizeTitleCase(row.province)).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    quickProvince.innerHTML = ['<option value="">All Provinces</option>', ...provinces.map((province) => `<option value="${province}">${province}</option>`)].join('');
    quickProvince.onchange = () => renderRatesTables(_currentRates);
}

async function saveRates() {
    authToken = localStorage.getItem('authToken') || authToken;
    if (!ensureAuth()) return false;
    if (_editingAddOnId) {
        showRatesStatus('Save or cancel the add-on edit before saving changes.', 'error');
        return false;
    }

    collectRatesFromInputs();
    normalizeSelfDriveTierRates(_currentRates);
    const selfDriveRateKeys = new Set();
    const invalidSelfDriveRate = _currentRates.selfDrive.some(rate => {
        const tier = getSelfDriveDurationTier(rate);
        const key = [
            normalizeRouteCompareText(rate.type),
            tier?.id || '',
            normalizeRouteCompareText(rate.area)
        ].join('|');
        const duplicate = selfDriveRateKeys.has(key);
        selfDriveRateKeys.add(key);
        return !rate.type || !tier || !rate.area ||
            !Number.isFinite(Number(rate.dailyRate)) || Number(rate.dailyRate) < 0 ||
            !Number.isFinite(Number(rate.overtimeRate)) || Number(rate.overtimeRate) < 0 ||
            duplicate;
    });
    if (invalidSelfDriveRate) {
        showRatesStatus('Each Self-Drive rate needs a vehicle type, duration tier, area, and non-negative daily and overtime prices. Duplicate type/tier/area rows are not allowed.', 'error');
        return false;
    }

    const invalidDiscountRule = (_currentRates.selfDriveDiscountRules || []).some(rule =>
        !Number.isInteger(Number(rule.minDays)) ||
        Number(rule.minDays) < 1 ||
        (rule.maxDays !== null && (!Number.isInteger(Number(rule.maxDays)) || Number(rule.maxDays) < Number(rule.minDays))) ||
        !['percent', 'fixed'].includes(rule.discountType) ||
        !Number.isFinite(Number(rule.value)) ||
        Number(rule.value) < 0 ||
        (rule.discountType === 'percent' && Number(rule.value) > 100)
    );
    if (invalidDiscountRule) {
        showRatesStatus('Enter valid discount rules: minimum days must be at least 1, maximum days must be blank or no less than minimum, percentage discounts must be 0–100, and fixed discounts cannot be negative.', 'error');
        return false;
    }
    const invalidOvertimeRate = (_currentRates.overtimeRates || []).some(rate =>
        !Number.isFinite(Number(rate.hourlyRate)) ||
        Number(rate.hourlyRate) < 0 ||
        (rate.fullDayAfterHours !== null &&
            (!Number.isFinite(Number(rate.fullDayAfterHours)) || Number(rate.fullDayAfterHours) <= 0 || Number(rate.fullDayAfterHours) >= 24))
    );
    if (invalidOvertimeRate) {
        showRatesStatus('Enter non-negative hourly rates and leave the full-day conversion threshold blank or set it between 0 and 24 hours.', 'error');
        return false;
    }

    const { response, data } = await requestWithFallback('/rates', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ rates: _currentRates })
    });
    if (response.ok) {
        _currentRates = data.rates || {};
        _currentRates.airportTransfers = Array.isArray(_currentRates.airportTransfers) ? _currentRates.airportTransfers : [];
        _currentRates.inboundOutbound = Array.isArray(_currentRates.inboundOutbound) ? _currentRates.inboundOutbound : [];
        _currentRates.withDriver = Array.isArray(_currentRates.withDriver) ? _currentRates.withDriver : [];
        _currentRates.selfDrive = Array.isArray(_currentRates.selfDrive) ? _currentRates.selfDrive : [];
        _currentRates.selfDriveDelivery = Array.isArray(_currentRates.selfDriveDelivery) ? _currentRates.selfDriveDelivery : [];
        _currentRates.selfDriveReturn = Array.isArray(_currentRates.selfDriveReturn) ? _currentRates.selfDriveReturn : [];
        _currentRates.addOns = Array.isArray(_currentRates.addOns) ? _currentRates.addOns : [];
        _currentRates.selfDriveDiscountRules = Array.isArray(_currentRates.selfDriveDiscountRules) ? _currentRates.selfDriveDiscountRules : [];
        _currentRates.overtimeRates = normalizeOvertimeRateConfigs(_currentRates);
        normalizeSelfDriveTierRates(_currentRates);
        syncSelfDriveOvertimeRates(_currentRates);
        renderRatesTables(_currentRates);
        showRatesStatus(
            _activeRatesTab === 'addOns' ? 'Add-ons saved successfully!' :
                _activeRatesTab === 'fees' ? 'Fee changes saved successfully!' :
                    _activeRatesTab === 'overtimeRates' ? 'Overtime rates saved successfully!' : 'Rates saved successfully!',
            'success'
        );
        return true;
    } else {
        showRatesStatus(data.error || 'Failed to save rates.', 'error');
        return false;
    }
}

function collectRatesFromInputs() {
    if (!_currentRates) return;

    // Airport transfers
    _currentRates.airportTransfers.forEach(row => {
        const destinationEl = document.getElementById(`at-${row.id}-destination`);
        if (destinationEl) row.destination = destinationEl.value.trim();
        ['sedan', 'mpv', 'ev'].forEach(key => {
            const el = document.getElementById(`at-${row.id}-${key}`);
            if (el) row[key] = parseInt(el.value, 10) || 0;
        });
    });

    // Inbound/Outbound transfers
    if (_currentRates.inboundOutbound) {
        _currentRates.inboundOutbound.forEach(row => {
            ['sedan', 'mpv', 'ev'].forEach(key => {
                const el = document.getElementById(`ib-${row.id}-${key}`);
                if (el) row[key] = parseInt(el.value, 10) || 0;
            });
        });
    }

    // With driver
    _currentRates.withDriver.forEach(row => {
        ['sedan', 'mpv', 'ev'].forEach(key => {
            const el = document.getElementById(`wd-${row.id}-${key}`);
            if (el) row[key] = parseInt(el.value, 10) || 0;
        });
    });

    _currentRates.overtimeRates = normalizeOvertimeRateConfigs(_currentRates);
    _currentRates.overtimeRates.forEach(rate => {
        const hourlyRate = document.getElementById(`ot-${rate.id}-hourly`);
        const conversionHours = document.getElementById(`ot-${rate.id}-conversion`);
        if (hourlyRate) rate.hourlyRate = parseFloat(hourlyRate.value) || 0;
        if (conversionHours) rate.fullDayAfterHours = conversionHours.value.trim() ? parseFloat(conversionHours.value) || 0 : null;
    });
    syncSelfDriveOvertimeRates(_currentRates);

    _currentRates.selfDriveDiscountRules = _currentRates.selfDriveDiscountRules || [];
    _currentRates.selfDriveDiscountRules.forEach(rule => {
        const minDays = document.getElementById(`sddr-${rule.id}-min`);
        const maxDays = document.getElementById(`sddr-${rule.id}-max`);
        const discountType = document.getElementById(`sddr-${rule.id}-type`);
        const value = document.getElementById(`sddr-${rule.id}-value`);
        if (minDays) rule.minDays = Number(minDays.value) || 0;
        if (maxDays) rule.maxDays = maxDays.value.trim() ? Number(maxDays.value) || 0 : null;
        if (discountType) rule.discountType = discountType.value;
        if (value) rule.value = parseFloat(value.value) || 0;
    });

    ['selfDriveDelivery', 'selfDriveReturn'].forEach((group) => {
        (_currentRates[group] || []).forEach(row => {
            const locationEl = document.getElementById(`sd-${group}-${row.id}-location`);
            const el = document.getElementById(`sd-${group}-${row.id}-rate`);
            if (locationEl) row.location = locationEl.value.trim();
            if (el) row.rate = parseInt(el.value, 10) || 0;
        });
    });
}

function toggleRatesSubmenu(event) {
    toggleSidebarSubmenu(event, 'ratesSubmenu');
}

async function openRatesTab(tab) {
    showView('ratesManagement');
    if (!_currentRates) {
        await loadRates();
    } else if (!_ratesTablesRendered) {
        initializeAirportRatesSuggestions();
        renderRatesTables(_currentRates);
        renderInboundOutboundProvinceOptions(_currentRates);
    }
    switchRatesTab(tab);
    syncRatesTabControls();

    document.querySelectorAll('.nav-submenu-item').forEach(item => {
        item.classList.toggle('active', item.dataset.tab === tab);
    });

    const submenu = document.getElementById('ratesSubmenu');
    const button = document.getElementById('ratesNavItem');
    if (submenu) {
        submenu.classList.remove('is-open');
        submenu.classList.add('hidden');
        submenu.style.display = 'none';
    }
    if (button) {
        button.setAttribute('aria-expanded', 'false');
        button.querySelector('.nav-item-chevron')?.classList.remove('is-open');
    }
}

function syncRatesTabControls() {
    const controls = document.getElementById('ratesTabControls');
    if (!controls) return;

    controls.classList.add('hidden');
    controls.style.display = 'none';
}

function updateRatesCount(elementId, visibleCount, totalCount, itemLabel) {
    const countElement = document.getElementById(elementId);
    if (!countElement) return;
    countElement.textContent = visibleCount === totalCount
        ? `${totalCount} ${totalCount === 1 ? itemLabel : `${itemLabel}s`}`
        : `${visibleCount} shown · ${totalCount} total`;
}

function getSelfDriveRateTypes(rates) {
    const types = [
        ...SELF_DRIVE_VEHICLE_TYPES,
        ...(rates || []).map(row => String(row.type || row.vehicleType || '').trim())
    ].filter(Boolean);
    return Array.from(new Map(types.map(type => [normalizeRouteCompareText(type), type])).values());
}

function getSelfDriveRateAreas(rates) {
    const bookingAreas = Array.from(document.getElementById('fpArea')?.options || [])
        .map(option => String(option.value || '').trim())
        .filter(value => value && !/^(select|choose|all areas)$/i.test(value));
    const configuredAreas = (rates || []).map(row => String(row.area || row.region || '').trim());
    const areas = [SELF_DRIVE_DEFAULT_AREA, ...bookingAreas, ...configuredAreas].filter(Boolean);
    return Array.from(new Map(areas.map(area => [normalizeRouteCompareText(area), area])).values());
}

function replaceSelectOptions(select, options, placeholder, selectedValue = '') {
    if (!select) return;
    const desiredValue = String(selectedValue || '');
    select.replaceChildren();
    const placeholderOption = document.createElement('option');
    placeholderOption.value = '';
    placeholderOption.textContent = placeholder;
    select.appendChild(placeholderOption);
    options.forEach(item => {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        select.appendChild(option);
    });
    select.value = options.some(item => item.value === desiredValue) ? desiredValue : '';
}

function renderSelfDriveRateControls(rates) {
    const types = getSelfDriveRateTypes(rates);
    const areas = getSelfDriveRateAreas(rates);
    const tiers = SELF_DRIVE_DURATION_TIERS.map(tier => ({ value: tier.id, label: tier.label }));
    replaceSelectOptions(
        document.getElementById('selfDriveRateTypeFilter'),
        types.map(type => ({ value: type, label: type })),
        'All vehicle types',
        _selfDriveRateFilters.vehicleType
    );
    replaceSelectOptions(
        document.getElementById('selfDriveRateTierFilter'),
        tiers,
        'All duration tiers',
        _selfDriveRateFilters.durationTier
    );
    replaceSelectOptions(
        document.getElementById('selfDriveRateAreaFilter'),
        areas.map(area => ({ value: area, label: area })),
        'All booking areas',
        _selfDriveRateFilters.area
    );
    _selfDriveRateFilters.vehicleType = document.getElementById('selfDriveRateTypeFilter')?.value || '';
    _selfDriveRateFilters.durationTier = document.getElementById('selfDriveRateTierFilter')?.value || '';
    _selfDriveRateFilters.area = document.getElementById('selfDriveRateAreaFilter')?.value || '';
    replaceSelectOptions(
        document.getElementById('selfDriveRateType'),
        types.map(type => ({ value: type, label: type })),
        'Select vehicle type',
        document.getElementById('selfDriveRateType')?.value || types[0] || ''
    );
    replaceSelectOptions(
        document.getElementById('selfDriveRateTier'),
        tiers,
        'Select duration tier',
        document.getElementById('selfDriveRateTier')?.value || SELF_DRIVE_DURATION_TIERS[0].id
    );
    replaceSelectOptions(
        document.getElementById('selfDriveRateArea'),
        areas.map(area => ({ value: area, label: area })),
        'Select booking area',
        document.getElementById('selfDriveRateArea')?.value || SELF_DRIVE_DEFAULT_AREA
    );
}

function renderSelfDriveTierRates(rates) {
    const container = document.getElementById('selfDriveRatesTable');
    if (!container) return;

    renderSelfDriveRateControls(rates);
    const filteredRates = rates.filter(row =>
        (!_selfDriveRateFilters.vehicleType ||
            normalizeRouteCompareText(row.type) === normalizeRouteCompareText(_selfDriveRateFilters.vehicleType)) &&
        (!_selfDriveRateFilters.durationTier ||
            getSelfDriveDurationTier(row)?.id === _selfDriveRateFilters.durationTier) &&
        (!_selfDriveRateFilters.area ||
            normalizeRouteCompareText(row.area || row.region || SELF_DRIVE_DEFAULT_AREA) ===
                normalizeRouteCompareText(_selfDriveRateFilters.area))
    );
    updateRatesCount('selfDriveRatesCount', filteredRates.length, rates.length, 'rate');
    container.replaceChildren();

    const table = document.createElement('table');
    table.className = 'rates-table self-drive-tier-table';
    table.innerHTML = '<thead><tr><th>Vehicle Category / Type</th><th>Duration Tier</th><th>Booking Area / Region</th><th>Daily Rate (₱)</th><th>Overtime Rate (₱/hr)</th><th>Actions</th></tr></thead>';
    const tbody = document.createElement('tbody');

    if (!filteredRates.length) {
        const row = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.colSpan = 6;
        emptyCell.className = 'self-drive-rates-empty';
        emptyCell.textContent = rates.length
            ? 'No rates match these filters.'
            : 'No Self-Drive rates configured. Add a rate to get started.';
        row.appendChild(emptyCell);
        tbody.appendChild(row);
    } else {
        filteredRates.forEach(rate => {
            const row = document.createElement('tr');
            const tier = getSelfDriveDurationTier(rate) || SELF_DRIVE_DURATION_TIERS[0];
            const cells = [
                { label: 'Vehicle Category / Type', text: rate.type || rate.vehicleType || '—', badge: true },
                { label: 'Duration Tier', text: tier.label },
                { label: 'Booking Area / Region', text: rate.area || rate.region || SELF_DRIVE_DEFAULT_AREA },
                { label: 'Daily Rate (₱)', text: formatMoney(Number(rate.dailyRate) || 0) },
                { label: 'Overtime Rate (₱/hr)', text: `${formatMoney(Number(rate.overtimeRate) || 0)} / hr` }
            ];
            cells.forEach(cellData => {
                const cell = document.createElement('td');
                cell.dataset.label = cellData.label;
                if (cellData.badge) {
                    const badge = document.createElement('span');
                    badge.className = 'rates-badge';
                    badge.textContent = cellData.text;
                    cell.appendChild(badge);
                } else {
                    cell.textContent = cellData.text;
                }
                row.appendChild(cell);
            });

            const actionCell = document.createElement('td');
            actionCell.dataset.label = 'Actions';
            const actions = document.createElement('div');
            actions.className = 'addons-row-actions self-drive-rate-actions';
            actions.append(
                createAddOnActionButton('fa-solid fa-pen', `Edit ${rate.type} ${tier.label} rate`, () => openSelfDriveRateForm(rate.id), 'is-edit'),
                createAddOnActionButton('fa-solid fa-trash', `Remove ${rate.type} ${tier.label} rate`, () => removeSelfDriveRate(rate.id), 'is-remove')
            );
            actionCell.appendChild(actions);
            row.appendChild(actionCell);
            tbody.appendChild(row);
        });
    }

    table.appendChild(tbody);
    container.appendChild(table);
}

function applySelfDriveRateFilters() {
    _selfDriveRateFilters = {
        vehicleType: document.getElementById('selfDriveRateTypeFilter')?.value || '',
        durationTier: document.getElementById('selfDriveRateTierFilter')?.value || '',
        area: document.getElementById('selfDriveRateAreaFilter')?.value || ''
    };
    renderSelfDriveTierRates(_currentRates?.selfDrive || []);
}

function clearSelfDriveRateFilters() {
    _selfDriveRateFilters = { vehicleType: '', durationTier: '', area: '' };
    renderSelfDriveTierRates(_currentRates?.selfDrive || []);
}

function openSelfDriveRateForm(rateId = null) {
    if (!_currentRates) return;
    const form = document.getElementById('selfDriveRateForm');
    const row = rateId ? _currentRates.selfDrive.find(rate => rate.id === rateId) : null;
    if (rateId && !row) return;

    _editingSelfDriveRateId = row?.id || null;
    renderSelfDriveRateControls(_currentRates.selfDrive);
    form.hidden = false;
    document.getElementById('selfDriveRateFormTitle').textContent = row ? 'Edit Self-Drive Rate' : 'Add Self-Drive Rate';
    document.getElementById('selfDriveRateType').value = row?.type || SELF_DRIVE_VEHICLE_TYPES[0];
    document.getElementById('selfDriveRateTier').value = getSelfDriveDurationTier(row)?.id || SELF_DRIVE_DURATION_TIERS[0].id;
    document.getElementById('selfDriveRateArea').value = row?.area || SELF_DRIVE_DEFAULT_AREA;
    document.getElementById('selfDriveRateDaily').value = row ? Number(row.dailyRate) || 0 : '';
    document.getElementById('selfDriveRateOvertime').value = row
        ? Number(row.overtimeRate) || 0
        : getDefaultSelfDriveOvertimeRate(document.getElementById('selfDriveRateType').value);
    document.getElementById('selfDriveRateType').focus();
}

function getDefaultSelfDriveOvertimeRate(vehicleType) {
    const config = normalizeOvertimeRateConfigs(_currentRates || {}).find(rate =>
        normalizeRouteCompareText(rate.vehicleType) === normalizeRouteCompareText(vehicleType)
    );
    const input = config && document.getElementById(`ot-${config.id}-hourly`);
    return Number(input?.value ?? config?.hourlyRate) || 0;
}

function setSelfDriveOvertimeDefault() {
    const input = document.getElementById('selfDriveRateOvertime');
    const type = document.getElementById('selfDriveRateType')?.value;
    if (input) input.value = getDefaultSelfDriveOvertimeRate(type);
}

function closeSelfDriveRateForm() {
    _editingSelfDriveRateId = null;
    const form = document.getElementById('selfDriveRateForm');
    form?.reset();
    if (form) form.hidden = true;
}

function saveSelfDriveRateForm(event) {
    event.preventDefault();
    if (!_currentRates) return false;

    const type = document.getElementById('selfDriveRateType')?.value.trim() || '';
    const tierId = document.getElementById('selfDriveRateTier')?.value || '';
    const area = document.getElementById('selfDriveRateArea')?.value.trim() || '';
    const dailyValue = document.getElementById('selfDriveRateDaily')?.value;
    const overtimeValue = document.getElementById('selfDriveRateOvertime')?.value;
    const dailyRate = Number(dailyValue);
    const overtimeRate = Number(overtimeValue);
    const tier = SELF_DRIVE_DURATION_TIERS.find(item => item.id === tierId);
    if (!type || !tier || !area || dailyValue === '' || overtimeValue === '' ||
        !Number.isFinite(dailyRate) || dailyRate < 0 ||
        !Number.isFinite(overtimeRate) || overtimeRate < 0) {
        showRatesStatus('Choose a vehicle type, duration tier, and area, then enter non-negative daily and overtime rates.', 'error');
        return false;
    }

    const duplicate = _currentRates.selfDrive.find(rate =>
        rate.id !== _editingSelfDriveRateId &&
        normalizeRouteCompareText(rate.type) === normalizeRouteCompareText(type) &&
        getSelfDriveDurationTier(rate)?.id === tier.id &&
        normalizeRouteCompareText(rate.area || rate.region || SELF_DRIVE_DEFAULT_AREA) === normalizeRouteCompareText(area)
    );
    if (duplicate) {
        showRatesStatus('A rate already exists for this vehicle type, duration tier, and booking area.', 'error');
        return false;
    }

    const existing = _currentRates.selfDrive.find(rate => rate.id === _editingSelfDriveRateId);
    const nextRate = {
        ...(existing || {}),
        id: existing?.id || `sd-${Date.now()}`,
        vehicle: existing?.vehicle || type,
        type,
        durationTier: tier.id,
        minDays: tier.minDays,
        maxDays: tier.maxDays,
        area,
        dailyRate,
        overtimeRate
    };
    if (existing) Object.assign(existing, nextRate);
    else _currentRates.selfDrive.push(nextRate);

    closeSelfDriveRateForm();
    renderSelfDriveTierRates(_currentRates.selfDrive);
    showRatesStatus(`${existing ? 'Self-Drive rate updated' : 'Self-Drive rate added'}. Click Save All Rates to apply live.`, 'success');
    return false;
}

function removeSelfDriveRate(rateId) {
    const rate = _currentRates?.selfDrive?.find(item => item.id === rateId);
    if (!rate || !window.confirm(`Remove ${rate.type} ${getSelfDriveDurationTier(rate)?.label || ''} rate?`)) return;
    _currentRates.selfDrive = _currentRates.selfDrive.filter(item => item.id !== rateId);
    renderSelfDriveTierRates(_currentRates.selfDrive);
    showRatesStatus('Self-Drive rate removed. Click Save All Rates to apply live.', 'success');
}

function renderRatesTables(rates) {
    // Airport transfers table
    const atEl = document.getElementById('airportRatesTable');
    if (atEl && rates.airportTransfers) {
        const activeProvinceFilter = getAirportProvinceFilterValue();
        const airportRows = activeProvinceFilter
            ? rates.airportTransfers.filter((row) => normalizeTitleCase(row.province) === activeProvinceFilter)
            : rates.airportTransfers;
        updateRatesCount('airportRatesCount', airportRows.length, rates.airportTransfers.length, 'route');

        atEl.innerHTML = `
            <table class="rates-table">
                <thead><tr>
                    <th>Province</th><th>Destination</th>
                    <th>Sedan (₱)</th><th>MPV (₱)</th><th>Electric MPV (₱)</th><th>Reorder / Action</th>
                </tr></thead>
                <tbody>
                    ${airportRows.map(r => `
                        <tr data-route-id="${r.id}" class="${_keyboardAirportRouteId === r.id ? 'is-keyboard-dragging' : ''}">
                            <td data-label="Province"><span class="rates-badge">${r.province}</span></td>
                            <td data-label="Destination"><input type="text" id="at-${r.id}-destination" value="${r.destination}" class="rates-input rates-location-input" aria-label="Destination for ${r.province} route"></td>
                            <td data-label="Sedan (₱)"><input type="number" id="at-${r.id}-sedan" value="${r.sedan}" min="0" class="rates-input" aria-label="Sedan rate for ${r.destination}"></td>
                            <td data-label="MPV (₱)"><input type="number" id="at-${r.id}-mpv" value="${r.mpv}" min="0" class="rates-input" aria-label="MPV rate for ${r.destination}"></td>
                            <td data-label="Electric MPV (₱)"><input type="number" id="at-${r.id}-ev" value="${r.ev}" min="0" class="rates-input" aria-label="Electric MPV rate for ${r.destination}"></td>
                            <td data-label="Actions">
                                <div class="rates-row-actions">
                                    ${renderAirportDragHandle(r.id)}
                                    <button type="button" class="btn-action btn-delete rates-delete-action" onclick="removeAirportRoute('${r.id}')" aria-label="Remove ${r.destination} airport route" title="Remove ${r.destination}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                                </div>
                            </td>
                        </tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:#64748b; padding:18px;">No routes for selected province.</td></tr>'}
                </tbody>
            </table>`;
        bindAirportRouteSorting(atEl);
    }

    // Inbound/Outbound table
    const ibEl = document.getElementById('inboundOutboundRatesTable');
    if (ibEl && rates.inboundOutbound) {
        const activeProvinceFilter = normalizeTitleCase(document.getElementById('ibRateProvinceQuick')?.value || '');
        const inboundRows = activeProvinceFilter
            ? rates.inboundOutbound.filter((row) => normalizeTitleCase(row.province) === activeProvinceFilter)
            : rates.inboundOutbound;

        ibEl.innerHTML = `
            <table class="rates-table">
                <thead><tr>
                    <th>Province</th><th>Destination</th>
                    <th>Sedan (₱)</th><th>MPV (₱)</th><th>Electric MPV (₱)</th><th>Action</th>
                </tr></thead>
                <tbody>
                    ${inboundRows.map(r => `
                        <tr>
                            <td data-label="Province"><span class="rates-badge">${r.province}</span></td>
                            <td data-label="Destination"><strong>${r.destination}</strong></td>
                            <td data-label="Sedan (₱)"><input type="number" id="ib-${r.id}-sedan" value="${r.sedan}" min="0" class="rates-input" aria-label="Sedan rate for ${r.destination}"></td>
                            <td data-label="MPV (₱)"><input type="number" id="ib-${r.id}-mpv" value="${r.mpv}" min="0" class="rates-input" aria-label="MPV rate for ${r.destination}"></td>
                            <td data-label="Electric MPV (₱)"><input type="number" id="ib-${r.id}-ev" value="${r.ev}" min="0" class="rates-input" aria-label="Electric MPV rate for ${r.destination}"></td>
                            <td data-label="Actions"><button type="button" class="btn-action btn-delete rates-delete-action" onclick="removeInboundOutboundRoute('${r.id}')" aria-label="Remove ${r.destination} route" title="Remove ${r.destination}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button></td>
                        </tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:#64748b; padding:18px;">No routes for selected province.</td></tr>'}
                </tbody>
            </table>`;
        updateRatesCount('inboundOutboundRatesCount', inboundRows.length, rates.inboundOutbound.length, 'route');
    }

    // With driver table
    const wdEl = document.getElementById('withDriverRatesTable');
    if (wdEl && rates.withDriver) {
        updateRatesCount('withDriverRatesCount', rates.withDriver.length, rates.withDriver.length, 'service');
        wdEl.innerHTML = `
            <table class="rates-table">
                <thead><tr>
                    <th>Service Type</th>
                    <th>Sedan (₱)</th><th>MPV (₱)</th><th>Electric MPV (₱)</th>
                </tr></thead>
                <tbody>
                    ${rates.withDriver.map(r => `
                        <tr>
                            <td data-label="Service"><strong>${r.service}</strong></td>
                            <td data-label="Sedan (₱)"><input type="number" id="wd-${r.id}-sedan" value="${r.sedan}" min="0" class="rates-input" aria-label="Sedan rate for ${r.service}"></td>
                            <td data-label="MPV (₱)"><input type="number" id="wd-${r.id}-mpv" value="${r.mpv}" min="0" class="rates-input" aria-label="MPV rate for ${r.service}"></td>
                            <td data-label="Electric MPV (₱)"><input type="number" id="wd-${r.id}-ev" value="${r.ev}" min="0" class="rates-input" aria-label="Electric MPV rate for ${r.service}"></td>
                        </tr>`).join('')}
                </tbody>
            </table>`;
    }

    renderSelfDriveTierRates(rates.selfDrive || []);
    renderSelfDriveDiscountRules(rates.selfDriveDiscountRules || []);
    renderOvertimeRatesTable(rates.overtimeRates || []);
    renderFeesTable();
    renderAddOnsTable();
    _ratesTablesRendered = true;
}

function renderOvertimeRatesTable(overtimeRates) {
    const container = document.getElementById('overtimeRatesTable');
    if (!container) return;

    container.innerHTML = `
        <table class="rates-table">
            <thead><tr><th>Vehicle Type</th><th>Overtime Rate (₱ / hour)</th><th>Convert to full-day rate at (hours, optional)</th></tr></thead>
            <tbody>
                ${overtimeRates.map(rate => `
                    <tr>
                        <td data-label="Vehicle Type"><strong>${rate.vehicleType}</strong></td>
                        <td data-label="Overtime Rate (₱ / hour)"><input type="number" id="ot-${rate.id}-hourly" value="${Number(rate.hourlyRate) || 0}" min="0" step="0.01" class="rates-input" aria-label="${rate.vehicleType} hourly overtime rate"></td>
                        <td data-label="Convert to full-day rate at (hours, optional)"><input type="number" id="ot-${rate.id}-conversion" value="${rate.fullDayAfterHours ?? ''}" min="0.01" max="23.99" step="0.01" class="rates-input" aria-label="${rate.vehicleType} overtime hours before conversion to a full day"></td>
                    </tr>`).join('')}
            </tbody>
        </table>`;
}

function renderSelfDriveDiscountRules(rules) {
    const container = document.getElementById('selfDriveDiscountRulesTable');
    if (!container) return;

    if (!rules.length) {
        container.innerHTML = '<p class="rates-context-note">No multi-day discounts configured.</p>';
        return;
    }

    container.innerHTML = `
        <table class="rates-table">
            <thead><tr><th>From (days)</th><th>Through (days, optional)</th><th>Discount type</th><th>Discount value</th><th>Action</th></tr></thead>
            <tbody>
                ${rules.map(rule => `
                    <tr>
                        <td data-label="From (days)"><input type="number" id="sddr-${rule.id}-min" value="${rule.minDays ?? 1}" min="1" step="1" class="rates-input" aria-label="Minimum rental days"></td>
                        <td data-label="Through (days, optional)"><input type="number" id="sddr-${rule.id}-max" value="${rule.maxDays ?? ''}" min="1" step="1" class="rates-input" aria-label="Maximum rental days"></td>
                        <td data-label="Discount type">
                            <select id="sddr-${rule.id}-type" class="rates-input" aria-label="Discount type">
                                <option value="percent" ${rule.discountType !== 'fixed' ? 'selected' : ''}>Percentage (%)</option>
                                <option value="fixed" ${rule.discountType === 'fixed' ? 'selected' : ''}>Fixed amount (₱)</option>
                            </select>
                        </td>
                        <td data-label="Discount value"><input type="number" id="sddr-${rule.id}-value" value="${Number(rule.value) || 0}" min="0" step="0.01" class="rates-input" aria-label="Discount value"></td>
                        <td data-label="Action"><button type="button" class="btn-secondary" onclick="removeSelfDriveDiscountRule('${rule.id}')">Remove</button></td>
                    </tr>`).join('')}
            </tbody>
        </table>`;
}

function addSelfDriveDiscountRule() {
    if (!_currentRates) return;
    collectRatesFromInputs();
    _currentRates.selfDriveDiscountRules = _currentRates.selfDriveDiscountRules || [];
    _currentRates.selfDriveDiscountRules.push({
        id: `sddr${Date.now()}`,
        minDays: 3,
        maxDays: 6,
        discountType: 'percent',
        value: 0
    });
    renderSelfDriveDiscountRules(_currentRates.selfDriveDiscountRules);
}

function removeSelfDriveDiscountRule(ruleId) {
    if (!_currentRates) return;
    collectRatesFromInputs();
    _currentRates.selfDriveDiscountRules = (_currentRates.selfDriveDiscountRules || []).filter(rule => rule.id !== ruleId);
    renderSelfDriveDiscountRules(_currentRates.selfDriveDiscountRules);
}

function renderAddOnsTable() {
    const container = document.getElementById('addOnsRatesTable');
    if (!container || !_currentRates) return;

    const addOns = Array.isArray(_currentRates.addOns) ? _currentRates.addOns : [];
    const summary = document.getElementById('addOnsResultSummary');
    if (summary) summary.textContent = `${addOns.length} ${addOns.length === 1 ? 'add-on' : 'add-ons'} configured`;

    container.replaceChildren();
    const table = document.createElement('table');
    table.className = 'rates-table addons-table';
    table.innerHTML = '<thead><tr><th>Label</th><th>Rate (₱)</th><th>Action</th></tr></thead>';
    const tbody = document.createElement('tbody');

    if (!addOns.length) {
        const emptyRow = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.colSpan = 3;
        emptyCell.className = 'addons-empty-state';
        emptyCell.textContent = 'No add-ons yet. Add child seats, damage waivers, or other optional items above.';
        emptyRow.appendChild(emptyCell);
        tbody.appendChild(emptyRow);
    } else {
        addOns.forEach((addOn) => {
            const isEditing = addOn.id === _editingAddOnId;
            const row = document.createElement('tr');
            const labelCell = document.createElement('td');
            labelCell.dataset.label = 'Label';
            const rateCell = document.createElement('td');
            rateCell.dataset.label = 'Rate (₱)';
            const actionCell = document.createElement('td');
            actionCell.dataset.label = 'Action';
            const actions = document.createElement('div');
            actions.className = 'addons-row-actions';

            if (isEditing) {
                const labelInput = document.createElement('input');
                labelInput.type = 'text';
                labelInput.id = `addOn-${addOn.id}-label`;
                labelInput.className = 'rates-input';
                labelInput.maxLength = 100;
                labelInput.value = addOn.label || '';
                labelInput.setAttribute('aria-label', 'Add-on label');
                labelCell.appendChild(labelInput);

                const rateInput = document.createElement('input');
                rateInput.type = 'number';
                rateInput.min = '0';
                rateInput.step = '1';
                rateInput.id = `addOn-${addOn.id}-rate`;
                rateInput.className = 'rates-input';
                rateInput.value = addOn.rate ?? 0;
                rateInput.setAttribute('aria-label', 'Add-on rate in pesos');
                rateCell.appendChild(rateInput);

                actions.append(
                    createAddOnActionButton('fa-solid fa-check', 'Save add-on edit', () => saveRateAddOnEdit(addOn.id), 'is-save'),
                    createAddOnActionButton('fa-solid fa-xmark', 'Cancel add-on edit', cancelRateAddOnEdit, 'is-cancel')
                );
            } else {
                const label = document.createElement('strong');
                label.textContent = addOn.label || '';
                labelCell.appendChild(label);

                const rate = Number(addOn.rate);
                rateCell.textContent = `₱${Number.isFinite(rate) ? rate.toLocaleString('en-PH') : '0'}`;

                actions.append(
                    createAddOnActionButton('fa-solid fa-pen', `Edit ${addOn.label || 'add-on'}`, () => editRateAddOn(addOn.id), 'is-edit'),
                    createAddOnActionButton('fa-solid fa-trash', `Remove ${addOn.label || 'add-on'}`, () => removeRateAddOn(addOn.id), 'is-remove')
                );
            }

            actionCell.appendChild(actions);
            row.append(labelCell, rateCell, actionCell);
            tbody.appendChild(row);
        });
    }

    table.appendChild(tbody);
    container.appendChild(table);
}

function createAddOnActionButton(iconClass, label, onClick, variant) {
    const button = document.createElement('button');
    button.type = 'button';
    const actionClass = variant === 'is-remove' || variant === 'is-cancel'
        ? 'btn-delete'
        : variant === 'is-save'
            ? 'btn-approve'
            : 'btn-edit';
    button.className = `btn-action ${actionClass} addons-action-btn ${variant}${variant === 'is-remove' ? ' rates-delete-action' : ''}`;
    button.setAttribute('aria-label', label);
    button.title = label;
    const icon = document.createElement('i');
    icon.className = iconClass;
    icon.setAttribute('aria-hidden', 'true');
    button.appendChild(icon);
    button.addEventListener('click', onClick);
    return button;
}

function addRateAddOn(event) {
    event.preventDefault();
    if (!_currentRates) return;

    const label = document.getElementById('newAddOnLabel')?.value.trim() || '';
    const rateValue = document.getElementById('newAddOnRate')?.value;
    const rate = Number(rateValue);

    if (!label || rateValue === '' || !Number.isSafeInteger(rate) || rate < 0) {
        showRatesStatus('Enter a label and a whole-number rate of 0 or more.', 'error');
        return;
    }

    _currentRates.addOns.push({ id: `addon${Date.now()}`, label, rate });
    document.getElementById('addOnForm')?.reset();
    renderAddOnsTable();
    showRatesStatus('Add-on added. Click Save Add-On Changes to apply live.', 'success');
}

function editRateAddOn(addOnId) {
    _editingAddOnId = addOnId;
    renderAddOnsTable();
    document.getElementById(`addOn-${addOnId}-label`)?.focus();
}

function saveRateAddOnEdit(addOnId) {
    const addOn = _currentRates?.addOns?.find(item => item.id === addOnId);
    if (!addOn) return;

    const label = document.getElementById(`addOn-${addOnId}-label`)?.value.trim() || '';
    const rateValue = document.getElementById(`addOn-${addOnId}-rate`)?.value;
    const rate = Number(rateValue);
    if (!label || rateValue === '' || !Number.isSafeInteger(rate) || rate < 0) {
        showRatesStatus('Enter a label and a whole-number rate of 0 or more.', 'error');
        return;
    }

    Object.assign(addOn, { label, rate });
    _editingAddOnId = null;
    renderAddOnsTable();
    showRatesStatus('Add-on updated. Click Save Add-On Changes to apply live.', 'success');
}

function cancelRateAddOnEdit() {
    _editingAddOnId = null;
    renderAddOnsTable();
}

function removeRateAddOn(addOnId) {
    const addOn = _currentRates?.addOns?.find(item => item.id === addOnId);
    if (!addOn || !window.confirm(`Remove ${addOn.label || 'this add-on'}?`)) return;

    _currentRates.addOns = _currentRates.addOns.filter(item => item.id !== addOnId);
    renderAddOnsTable();
    showRatesStatus('Add-on removed. Click Save Add-On Changes to apply live.', 'success');
}

function renderFeesTable() {
    const container = document.getElementById('feesRatesTable');
    if (!container || !_currentRates) return;

    if (document.activeElement?.matches('#feesSearch, #feesTypeFilter')) {
        collectRatesFromInputs();
    }

    const selectedType = document.getElementById('feesTypeFilter')?.value || '';
    const searchTerm = String(document.getElementById('feesSearch')?.value || '').trim().toLowerCase();
    const allFeeRows = [
        ...(_currentRates.selfDriveDelivery || []).map(row => ({ ...row, group: 'selfDriveDelivery', type: 'delivery' })),
        ...(_currentRates.selfDriveReturn || []).map(row => ({ ...row, group: 'selfDriveReturn', type: 'return' }))
    ];
    const feeRows = allFeeRows.filter(row => (!selectedType || row.type === selectedType) &&
        (!searchTerm || String(row.location || '').toLowerCase().includes(searchTerm)));
    const deliveryCount = _currentRates.selfDriveDelivery?.length || 0;
    const returnCount = _currentRates.selfDriveReturn?.length || 0;
    const totalCount = deliveryCount + returnCount;
    const resultSummary = document.getElementById('feesResultSummary');
    const clearButton = document.getElementById('clearFeesFilters');
    const hasFilters = Boolean(selectedType || searchTerm);

    document.getElementById('feesTotalCount')?.replaceChildren(document.createTextNode(totalCount));
    document.getElementById('feesDeliveryCount')?.replaceChildren(document.createTextNode(deliveryCount));
    document.getElementById('feesReturnCount')?.replaceChildren(document.createTextNode(returnCount));
    if (resultSummary) {
        resultSummary.textContent = hasFilters
            ? `Showing ${feeRows.length} of ${totalCount} fee locations`
            : `${totalCount} ${totalCount === 1 ? 'location' : 'locations'} configured`;
    }
    if (clearButton) clearButton.hidden = !hasFilters;

    container.replaceChildren();
    const table = document.createElement('table');
    table.className = 'rates-table fees-table';
    table.innerHTML = '<thead><tr><th>Location</th><th>Type</th><th>Rate (₱)</th><th>Reorder / Action</th></tr></thead>';
    const tbody = document.createElement('tbody');

    if (!feeRows.length) {
        const emptyRow = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.colSpan = 4;
        emptyCell.className = 'fees-empty-state';
        emptyCell.textContent = hasFilters
            ? 'No fees match your search. Try changing or clearing the filters.'
            : 'No fee locations have been added yet.';
        emptyRow.appendChild(emptyCell);
        tbody.appendChild(emptyRow);
    } else {
        feeRows.forEach(row => {
            const tr = document.createElement('tr');
            tr.dataset.feeRowId = row.id;
            tr.dataset.feeGroup = row.group;
            if (_keyboardFeeRowId === row.id) tr.classList.add('is-keyboard-dragging');
            const locationCell = document.createElement('td');
            locationCell.dataset.label = 'Location';
            const locationInput = document.createElement('input');
            locationInput.type = 'text';
            locationInput.id = `sd-${row.group}-${row.id}-location`;
            locationInput.className = 'rates-input rates-location-input';
            locationInput.value = row.location || '';
            locationInput.setAttribute('aria-label', `${row.type} fee location`);
            locationCell.appendChild(locationInput);

            const typeCell = document.createElement('td');
            typeCell.dataset.label = 'Type';
            const typeBadge = document.createElement('span');
            typeBadge.className = `fees-type-badge is-${row.type}`;
            const typeIcon = document.createElement('i');
            typeIcon.className = row.type === 'delivery' ? 'fa-solid fa-truck' : 'fa-solid fa-rotate-left';
            typeIcon.setAttribute('aria-hidden', 'true');
            typeBadge.append(typeIcon, document.createTextNode(row.type === 'delivery' ? 'Delivery' : 'Return'));
            typeCell.appendChild(typeBadge);

            const rateCell = document.createElement('td');
            rateCell.dataset.label = 'Rate';
            const rateInput = document.createElement('input');
            rateInput.type = 'number';
            rateInput.min = '0';
            rateInput.step = '1';
            rateInput.id = `sd-${row.group}-${row.id}-rate`;
            rateInput.className = 'rates-input';
            rateInput.value = row.rate ?? 0;
            rateInput.setAttribute('aria-label', `${row.type} fee rate`);
            rateCell.appendChild(rateInput);

            const actionCell = document.createElement('td');
            actionCell.dataset.label = 'Action';
            const dragHandle = document.createElement('button');
            dragHandle.type = 'button';
            dragHandle.className = `rates-drag-handle fees-drag-handle${_keyboardFeeRowId === row.id ? ' is-active' : ''}`;
            dragHandle.dataset.feeDragHandle = row.id;
            dragHandle.dataset.feeGroup = row.group;
            dragHandle.setAttribute('aria-label', `Reorder ${row.type} fee`);
            dragHandle.setAttribute('aria-pressed', String(_keyboardFeeRowId === row.id));
            dragHandle.title = 'Press and hold, then drag to reorder';
            const dragIcon = document.createElement('i');
            dragIcon.className = 'fa-solid fa-grip-vertical';
            dragIcon.setAttribute('aria-hidden', 'true');
            dragHandle.appendChild(dragIcon);
            const removeButton = document.createElement('button');
            removeButton.type = 'button';
            removeButton.className = 'btn-action btn-delete rates-delete-action fees-remove-btn';
            removeButton.setAttribute('aria-label', `Remove ${row.type} fee for ${row.location}`);
            removeButton.title = `Remove ${row.location}`;
            const removeIcon = document.createElement('i');
            removeIcon.className = 'fa-solid fa-trash';
            removeIcon.setAttribute('aria-hidden', 'true');
            removeButton.appendChild(removeIcon);
            removeButton.addEventListener('click', () => removeSelfDriveLocationRate(row.group, row.id));
            const actions = document.createElement('div');
            actions.className = 'fees-row-actions';
            actions.append(dragHandle, removeButton);
            actionCell.appendChild(actions);

            tr.append(locationCell, typeCell, rateCell, actionCell);
            tbody.appendChild(tr);
        });
    }

    table.appendChild(tbody);
    container.appendChild(table);
    bindFeeRowSorting(container);
}

function clearFeesFilters() {
    const typeFilter = document.getElementById('feesTypeFilter');
    const searchInput = document.getElementById('feesSearch');
    if (typeFilter) typeFilter.value = '';
    if (searchInput) searchInput.value = '';
    renderFeesTable();
}

function bindFeeRowSorting(container) {
    if (_feeRowSortBound) return;
    _feeRowSortBound = true;

    container.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest('[data-fee-drag-handle]');
        if (!handle || (event.pointerType === 'mouse' && event.button !== 0)) return;

        event.preventDefault();
        collectRatesFromInputs();
        _keyboardFeeRowId = null;
        clearTimeout(_feeRowDragTimer);
        _feeRowDrag = {
            rowId: handle.dataset.feeDragHandle,
            group: handle.dataset.feeGroup,
            pointerId: event.pointerId,
            started: false
        };
        _feeRowDragTimer = setTimeout(() => {
            if (!_feeRowDrag) return;
            _feeRowDrag.started = true;
            container.querySelector(`tr[data-fee-row-id="${CSS.escape(_feeRowDrag.rowId)}"]`)?.classList.add('is-dragging');
            document.body.classList.add('is-fee-row-dragging');
        }, 180);
    });

    container.addEventListener('keydown', (event) => {
        const handle = event.target.closest('[data-fee-drag-handle]');
        if (!handle) return;
        const rowId = handle.dataset.feeDragHandle;
        const group = handle.dataset.feeGroup;

        if (event.code === 'Space') {
            event.preventDefault();
            if (_keyboardFeeRowId === rowId) {
                _keyboardFeeRowId = null;
                renderFeesTable();
                document.querySelector(`[data-fee-drag-handle="${CSS.escape(rowId)}"]`)?.focus();
            } else if (!_keyboardFeeRowId) {
                collectRatesFromInputs();
                _keyboardFeeRowId = rowId;
                renderFeesTable();
                document.querySelector(`[data-fee-drag-handle="${CSS.escape(rowId)}"]`)?.focus();
                showRatesStatus('Fee selected. Use the arrow keys to move it, then press Space to finish.', 'success');
            }
            return;
        }

        if (_keyboardFeeRowId !== rowId) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            _keyboardFeeRowId = null;
            renderFeesTable();
            document.querySelector(`[data-fee-drag-handle="${CSS.escape(rowId)}"]`)?.focus();
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            moveFeeRowInVisibleList(rowId, group, event.key === 'ArrowUp' ? -1 : 1);
            document.querySelector(`[data-fee-drag-handle="${CSS.escape(rowId)}"]`)?.focus();
        }
    });

    document.addEventListener('pointermove', (event) => {
        if (!_feeRowDrag || event.pointerId !== _feeRowDrag.pointerId || !_feeRowDrag.started) return;
        event.preventDefault();

        const draggedRow = container.querySelector(`tr[data-fee-row-id="${CSS.escape(_feeRowDrag.rowId)}"]`);
        const targetRow = document.elementFromPoint(event.clientX, event.clientY)?.closest('tr[data-fee-row-id]');
        container.querySelectorAll('.is-drop-before, .is-drop-after').forEach(row => row.classList.remove('is-drop-before', 'is-drop-after'));
        if (!draggedRow || !targetRow || targetRow === draggedRow || !container.contains(targetRow) || targetRow.dataset.feeGroup !== _feeRowDrag.group) return;

        const bounds = targetRow.getBoundingClientRect();
        const insertAfter = event.clientY >= bounds.top + bounds.height / 2;
        targetRow.classList.add(insertAfter ? 'is-drop-after' : 'is-drop-before');
        targetRow.parentElement.insertBefore(draggedRow, insertAfter ? targetRow.nextSibling : targetRow);
    }, { passive: false });

    const finishDrag = (event, cancelled = false) => {
        if (!_feeRowDrag || event.pointerId !== _feeRowDrag.pointerId) return;
        clearTimeout(_feeRowDragTimer);
        const drag = _feeRowDrag;
        _feeRowDrag = null;
        document.body.classList.remove('is-fee-row-dragging');
        container.querySelectorAll('.is-dragging, .is-drop-before, .is-drop-after').forEach(row => {
            row.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
        });

        if (!drag.started) return;
        if (cancelled) {
            renderFeesTable();
            return;
        }

        collectRatesFromInputs();
        const orderedIds = Array.from(container.querySelectorAll(`tbody tr[data-fee-group="${CSS.escape(drag.group)}"]`)).map(row => row.dataset.feeRowId);
        if (reorderVisibleFeeRows(drag.group, orderedIds)) {
            renderFeesTable();
            showRatesStatus('Fee order changed. Click Save Fee Changes to apply live.', 'success');
        } else {
            renderFeesTable();
        }
    };

    document.addEventListener('pointerup', event => finishDrag(event));
    document.addEventListener('pointercancel', event => finishDrag(event, true));
}

function getFilteredFeeRowIds(group) {
    const selectedType = document.getElementById('feesTypeFilter')?.value || '';
    const searchTerm = String(document.getElementById('feesSearch')?.value || '').trim().toLowerCase();
    const rows = _currentRates?.[group] || [];
    const type = group === 'selfDriveDelivery' ? 'delivery' : 'return';
    if (selectedType && selectedType !== type) return [];
    return rows.filter(row => !searchTerm || String(row.location || '').toLowerCase().includes(searchTerm)).map(row => row.id);
}

function reorderVisibleFeeRows(group, orderedIds) {
    const rows = _currentRates?.[group];
    if (!Array.isArray(rows) || orderedIds.length < 2) return false;

    const visibleIds = getFilteredFeeRowIds(group);
    if (orderedIds.length !== visibleIds.length || orderedIds.every((id, index) => id === visibleIds[index])) return false;

    const positions = [];
    rows.forEach((row, index) => {
        if (visibleIds.includes(row.id)) positions.push(index);
    });
    const rowById = new Map(rows.map(row => [row.id, row]));
    const reorderedRows = orderedIds.map(id => rowById.get(id)).filter(Boolean);
    if (reorderedRows.length !== positions.length) return false;
    positions.forEach((position, index) => {
        rows[position] = reorderedRows[index];
    });
    return true;
}

function moveFeeRowInVisibleList(rowId, group, direction) {
    const orderedIds = Array.from(document.querySelectorAll(`#feesRatesTable tbody tr[data-fee-group="${CSS.escape(group)}"]`)).map(row => row.dataset.feeRowId);
    const index = orderedIds.indexOf(rowId);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= orderedIds.length) return;
    [orderedIds[index], orderedIds[targetIndex]] = [orderedIds[targetIndex], orderedIds[index]];
    if (reorderVisibleFeeRows(group, orderedIds)) {
        renderFeesTable();
        showRatesStatus('Fee order changed. Click Save Fee Changes to apply live.', 'success');
    }
}

function renderAirportDragHandle(rowId) {
    const isKeyboardDragging = _keyboardAirportRouteId === rowId;
    return `<button type="button" class="rates-drag-handle${isKeyboardDragging ? ' is-active' : ''}" data-route-drag-handle="${rowId}" aria-label="Reorder route" aria-pressed="${isKeyboardDragging}" title="Press and hold, then drag to reorder">
        <i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>
    </button>`;
}

function bindAirportRouteSorting(container) {
    if (_airportRouteSortBound) return;
    _airportRouteSortBound = true;

    container.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest('[data-route-drag-handle]');
        if (!handle || (event.pointerType === 'mouse' && event.button !== 0)) return;

        event.preventDefault();
        collectRatesFromInputs();
        _keyboardAirportRouteId = null;
        clearTimeout(_airportRouteDragTimer);
        _airportRouteDrag = {
            routeId: handle.dataset.routeDragHandle,
            pointerId: event.pointerId,
            started: false
        };
        _airportRouteDragTimer = setTimeout(() => {
            if (!_airportRouteDrag) return;
            _airportRouteDrag.started = true;
            container.querySelector(`tr[data-route-id="${CSS.escape(_airportRouteDrag.routeId)}"]`)?.classList.add('is-dragging');
            document.body.classList.add('is-airport-route-dragging');
        }, 180);
    });

    container.addEventListener('keydown', (event) => {
        const handle = event.target.closest('[data-route-drag-handle]');
        if (!handle) return;
        const routeId = handle.dataset.routeDragHandle;

        if (event.code === 'Space') {
            event.preventDefault();
            if (_keyboardAirportRouteId === routeId) {
                _keyboardAirportRouteId = null;
                renderRatesTables(_currentRates);
                document.querySelector(`[data-route-drag-handle="${CSS.escape(routeId)}"]`)?.focus();
            } else if (!_keyboardAirportRouteId) {
                collectRatesFromInputs();
                _keyboardAirportRouteId = routeId;
                renderRatesTables(_currentRates);
                document.querySelector(`[data-route-drag-handle="${CSS.escape(routeId)}"]`)?.focus();
                showRatesStatus('Route selected. Use the arrow keys to move it, then press Space to finish.', 'success');
            }
            return;
        }

        if (_keyboardAirportRouteId !== routeId) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            _keyboardAirportRouteId = null;
            renderRatesTables(_currentRates);
            document.querySelector(`[data-route-drag-handle="${CSS.escape(routeId)}"]`)?.focus();
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            moveAirportRoute(routeId, event.key === 'ArrowUp' ? 'up' : 'down');
            document.querySelector(`[data-route-drag-handle="${CSS.escape(routeId)}"]`)?.focus();
        }
    });

    document.addEventListener('pointermove', (event) => {
        if (!_airportRouteDrag || event.pointerId !== _airportRouteDrag.pointerId || !_airportRouteDrag.started) return;
        event.preventDefault();

        const draggedRow = container.querySelector(`tr[data-route-id="${CSS.escape(_airportRouteDrag.routeId)}"]`);
        const targetRow = document.elementFromPoint(event.clientX, event.clientY)?.closest('tr[data-route-id]');
        container.querySelectorAll('.is-drop-before, .is-drop-after').forEach(row => row.classList.remove('is-drop-before', 'is-drop-after'));
        if (!draggedRow || !targetRow || targetRow === draggedRow || !container.contains(targetRow)) return;

        const bounds = targetRow.getBoundingClientRect();
        const insertAfter = event.clientY >= bounds.top + bounds.height / 2;
        targetRow.classList.add(insertAfter ? 'is-drop-after' : 'is-drop-before');
        targetRow.parentElement.insertBefore(draggedRow, insertAfter ? targetRow.nextSibling : targetRow);
    }, { passive: false });

    const finishDrag = (event, cancelled = false) => {
        if (!_airportRouteDrag || event.pointerId !== _airportRouteDrag.pointerId) return;
        clearTimeout(_airportRouteDragTimer);
        const didStart = _airportRouteDrag.started;
        _airportRouteDrag = null;
        document.body.classList.remove('is-airport-route-dragging');
        container.querySelectorAll('.is-dragging, .is-drop-before, .is-drop-after').forEach(row => {
            row.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
        });

        if (!didStart) return;
        if (cancelled) {
            renderRatesTables(_currentRates);
            return;
        }

        collectRatesFromInputs();
        const rows = _currentRates?.airportTransfers || [];
        const orderedIds = Array.from(container.querySelectorAll('tbody tr[data-route-id]')).map(row => row.dataset.routeId);
        const activeProvinceFilter = getAirportProvinceFilterValue();
        const visibleIds = rows
            .filter(row => !activeProvinceFilter || normalizeTitleCase(row.province) === activeProvinceFilter)
            .map(row => row.id);
        if (orderedIds.every((id, index) => id === visibleIds[index])) return;

        const positions = [];
        rows.forEach((row, index) => {
            if (!activeProvinceFilter || normalizeTitleCase(row.province) === activeProvinceFilter) positions.push(index);
        });
        const rowById = new Map(rows.map(row => [row.id, row]));
        const reorderedRows = orderedIds.map(id => rowById.get(id)).filter(Boolean);
        positions.forEach((position, index) => {
            if (reorderedRows[index]) rows[position] = reorderedRows[index];
        });
        renderRatesTables(_currentRates);
        showRatesStatus('Route order changed. Click Save All Rates to apply live.', 'success');
    };

    document.addEventListener('pointerup', event => finishDrag(event));
    document.addEventListener('pointercancel', event => finishDrag(event, true));
}

function moveAirportRoute(routeId, direction) {
    if (!_currentRates || !Array.isArray(_currentRates.airportTransfers)) return;

    collectRatesFromInputs();
    const rows = _currentRates.airportTransfers;
    const activeProvinceFilter = getAirportProvinceFilterValue();
    const visibleRows = activeProvinceFilter
        ? rows.filter(row => normalizeTitleCase(row.province) === activeProvinceFilter)
        : rows;

    const visibleIndex = visibleRows.findIndex(row => row.id === routeId);
    if (visibleIndex === -1) return;

    let targetVisibleIndex = visibleIndex;
    if (direction === 'up') targetVisibleIndex = Math.max(0, visibleIndex - 1);
    if (direction === 'down') targetVisibleIndex = Math.min(visibleRows.length - 1, visibleIndex + 1);
    if (targetVisibleIndex === visibleIndex) return;

    const currentIndex = rows.findIndex(row => row.id === visibleRows[visibleIndex].id);
    const targetIndex = rows.findIndex(row => row.id === visibleRows[targetVisibleIndex].id);
    if (currentIndex === -1 || targetIndex === -1) return;

    [rows[currentIndex], rows[targetIndex]] = [rows[targetIndex], rows[currentIndex]];
    renderRatesTables(_currentRates);
    showRatesStatus('Route order changed. Click Save All Rates to apply live.', 'success');
}

function renderSelfDriveMoveActions(groupKey, rowId) {
    return `
    <button type="button" class="btn-secondary rates-move-button" onclick="moveSelfDriveLocationRate('${groupKey}', '${rowId}', 'up')" title="Move up" aria-label="Move location up">↑</button>
    <button type="button" class="btn-secondary rates-move-button" onclick="moveSelfDriveLocationRate('${groupKey}', '${rowId}', 'down')" title="Move down" aria-label="Move location down">↓</button>`;
}

function moveSelfDriveLocationRate(groupKey, rowId, direction) {
    if (!_currentRates || !Array.isArray(_currentRates[groupKey])) return;

    collectRatesFromInputs();
    const rows = _currentRates[groupKey];
    const currentIndex = rows.findIndex(row => row.id === rowId);
    if (currentIndex === -1) return;

    let targetIndex = currentIndex;
    if (direction === 'up') targetIndex = Math.max(0, currentIndex - 1);
    if (direction === 'down') targetIndex = Math.min(rows.length - 1, currentIndex + 1);
    if (targetIndex === currentIndex) return;

    const [row] = rows.splice(currentIndex, 1);
    rows.splice(targetIndex, 0, row);
    renderRatesTables(_currentRates);
    showRatesStatus('Location order changed. Click Save All Rates to apply live.', 'success');
}

function addRateFee() {
    if (!_currentRates) return;

    const typeInput = document.getElementById('newFeeType');
    const locationInput = document.getElementById('newFeeLocation');
    const rateInput = document.getElementById('newFeeRate');
    const groupKey = typeInput?.value === 'return' ? 'selfDriveReturn' : 'selfDriveDelivery';
    const location = String(locationInput?.value || '').trim();
    const rateValue = String(rateInput?.value ?? '').trim();
    const rate = Number(rateValue);

    if (!location) {
        showRatesStatus('Location name is required.', 'error');
        locationInput?.focus();
        return;
    }

    if (!rateValue || !Number.isFinite(rate) || rate < 0) {
        showRatesStatus('Enter a valid non-negative fee rate.', 'error');
        rateInput?.focus();
        return;
    }

    collectRatesFromInputs();
    if ((_currentRates[groupKey] || []).some(row => row.location.toLowerCase() === location.toLowerCase())) {
        showRatesStatus('That fee location already exists.', 'error');
        return;
    }

    _currentRates[groupKey] = _currentRates[groupKey] || [];
    _currentRates[groupKey].push({
        id: `${groupKey === 'selfDriveDelivery' ? 'sdd' : 'sdr'}${Date.now()}`,
        location,
        rate
    });

    renderRatesTables(_currentRates);
    if (locationInput) locationInput.value = '';
    if (rateInput) rateInput.value = '';
    showRatesStatus('Fee added. Click Save All Rates to apply live.', 'success');
}

function removeSelfDriveLocationRate(groupKey, rowId) {
    if (!_currentRates || !Array.isArray(_currentRates[groupKey])) return;
    collectRatesFromInputs();
    const row = _currentRates[groupKey].find(item => item.id === rowId);
    if (!row || !window.confirm(`Remove ${row.location}?`)) return;

    _currentRates[groupKey] = _currentRates[groupKey].filter(item => item.id !== rowId);
    renderRatesTables(_currentRates);
    showRatesStatus('Location removed. Click Save All Rates to apply live.', 'success');
}

function switchRatesTab(tab) {
    _activeRatesTab = tab;
    document.querySelectorAll('.rates-tab').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.rates-tab-pane').forEach(pane => pane.style.display = 'none');
    const activeBtn = document.querySelector(`.rates-tab[data-tab="${tab}"]`);
    const activePane = document.getElementById(`rates-tab-${tab}`);
    if (activeBtn) activeBtn.classList.add('active');
    if (activePane) activePane.style.display = 'block';

    const title = document.getElementById('ratesManagementTitle');
    const saveButton = document.getElementById('saveAllRatesBtn');
    const isFeesView = tab === 'fees';
    const isAddOnsView = tab === 'addOns';
    const isOvertimeRatesView = tab === 'overtimeRates';
    const sectionTitles = {
        airport: 'Airport Transfers',
        withDriver: 'With Driver',
        selfDrive: 'Self-Drive',
        overtimeRates: 'Overtime Rates',
        inboundOutbound: 'Inbound/Outbound'
    };
    if (title) title.textContent = isFeesView ? 'Fees' : isAddOnsView ? 'Add-Ons' : sectionTitles[tab] || 'Rates Management';
    if (saveButton) {
        saveButton.innerHTML = isFeesView
            ? '<i class="fa-solid fa-floppy-disk" style="margin-right:6px;"></i> Save Fee Changes'
            : isAddOnsView
                ? '<i class="fa-solid fa-floppy-disk" style="margin-right:6px;"></i> Save Add-On Changes'
                : isOvertimeRatesView
                    ? '<i class="fa-solid fa-floppy-disk" style="margin-right:6px;"></i> Save Overtime Rates'
                : '<i class="fa-solid fa-floppy-disk" style="margin-right:6px;"></i> Save All Rates';
    }
}

function addAirportRoute() {
    if (!_currentRates || !_currentRates.airportTransfers) return;

    const provinceEl = document.getElementById('rateProvince');
    const destinationEl = document.getElementById('rateDestination');
    const sedanEl = document.getElementById('rateSedan');
    const mpvEl = document.getElementById('rateMpv');
    const evEl = document.getElementById('rateEv');

    const province = normalizeTitleCase(provinceEl?.value || '');
    const destination = normalizeTitleCase(destinationEl?.value || '');
    const sedan = parseInt(sedanEl?.value || '0', 10);
    const mpv = parseInt(mpvEl?.value || '0', 10);
    const ev = parseInt(evEl?.value || '0', 10);

    if (!province || !destination) {
        showRatesStatus('Province and destination are required.', 'error');
        return;
    }

    const exists = _currentRates.airportTransfers.some(r =>
        String(r.province).toLowerCase() === province.toLowerCase() &&
        String(r.destination).toLowerCase() === destination.toLowerCase()
    );
    if (exists) {
        showRatesStatus('Route already exists.', 'error');
        return;
    }

    _currentRates.airportTransfers.push({
        id: `at${Date.now()}`,
        province,
        destination,
        sedan: Number.isFinite(sedan) ? sedan : 0,
        mpv: Number.isFinite(mpv) ? mpv : 0,
        ev: Number.isFinite(ev) ? ev : 0
    });

    renderRatesTables(_currentRates);
    initializeAirportRatesSuggestions();
    switchRatesTab('airport');

    if (provinceEl) provinceEl.value = '';
    if (destinationEl) destinationEl.value = '';
    if (sedanEl) sedanEl.value = '';
    if (mpvEl) mpvEl.value = '';
    if (evEl) evEl.value = '';

    showRatesStatus('Route added. Click Save All Rates to apply live.', 'success');
}

function addInboundOutboundRoute() {
    if (!_currentRates) {
        showRatesStatus('Unable to add route. Please open the rates tab and try again.', 'error');
        return;
    }
    _currentRates.inboundOutbound = _currentRates.inboundOutbound || [];

    const provinceEl = document.getElementById('ibRateProvince');
    const destinationEl = document.getElementById('ibRateDestination');
    const sedanEl = document.getElementById('ibRateSedan');
    const mpvEl = document.getElementById('ibRateMpv');
    const evEl = document.getElementById('ibRateEv');

    const province = normalizeTitleCase(provinceEl?.value || '');
    const destination = normalizeTitleCase(destinationEl?.value || '');
    const sedan = parseInt(sedanEl?.value || '0', 10);
    const mpv = parseInt(mpvEl?.value || '0', 10);
    const ev = parseInt(evEl?.value || '0', 10);

    if (!province || !destination) {
        showRatesStatus('Province and destination are required.', 'error');
        return;
    }

    const exists = _currentRates.inboundOutbound.some(r =>
        toLowerTrim(r.province) === toLowerTrim(province) &&
        toLowerTrim(r.destination) === toLowerTrim(destination)
    );

    if (exists) {
        showRatesStatus('Route already exists.', 'error');
        return;
    }

    _currentRates.inboundOutbound.push({
        id: `ib${Date.now()}`,
        province,
        destination,
        sedan: Number.isFinite(sedan) ? sedan : 0,
        mpv: Number.isFinite(mpv) ? mpv : 0,
        ev: Number.isFinite(ev) ? ev : 0
    });

    renderRatesTables(_currentRates);
    renderInboundOutboundProvinceOptions(_currentRates);
    switchRatesTab('inboundOutbound');

    if (provinceEl) provinceEl.value = '';
    if (destinationEl) destinationEl.value = '';
    if (sedanEl) sedanEl.value = '';
    if (mpvEl) mpvEl.value = '';
    if (evEl) evEl.value = '';

    showRatesStatus('Route added. Click Save All Rates to apply live.', 'success');
}

function removeInboundOutboundRoute(routeId) {
    if (!_currentRates || !_currentRates.inboundOutbound) return;
    if (!confirm('Remove this route?')) return;

    _currentRates.inboundOutbound = _currentRates.inboundOutbound.filter(r => r.id !== routeId);
    renderRatesTables(_currentRates);
    renderInboundOutboundProvinceOptions(_currentRates);
    showRatesStatus('Route removed. Click Save All Rates to apply live.', 'success');
}

function populateSuggestedAirportRoutes() {
    if (!_currentRates || !_currentRates.airportTransfers) return;

    const existingKeys = new Set(
        _currentRates.airportTransfers.map((row) =>
            `${normalizeTitleCase(row.province)}|${normalizeTitleCase(row.destination)}`
        )
    );

    let addedCount = 0;

    Object.entries(FRONTEND_AIRPORT_DESTINATIONS).forEach(([province, cities]) => {
        cities.forEach((destination) => {
            const normalizedProvince = normalizeTitleCase(province);
            const normalizedDestination = normalizeTitleCase(destination);
            const key = `${normalizedProvince}|${normalizedDestination}`;
            if (existingKeys.has(key)) return;

            const sedan = getDefaultAirportSedanRate(normalizedProvince, normalizedDestination);
            _currentRates.airportTransfers.push({
                id: `at${Date.now()}${Math.floor(Math.random() * 1000)}`,
                province: normalizedProvince,
                destination: normalizedDestination,
                sedan,
                mpv: Math.round(sedan * 1.2),
                ev: Math.round(sedan * 1.35)
            });

            existingKeys.add(key);
            addedCount += 1;
        });
    });

    _currentRates.airportTransfers.sort((a, b) => {
        const provinceCmp = String(a.province).localeCompare(String(b.province));
        if (provinceCmp !== 0) return provinceCmp;
        return String(a.destination).localeCompare(String(b.destination));
    });

    renderRatesTables(_currentRates);
    initializeAirportRatesSuggestions();
    switchRatesTab('airport');

    if (addedCount > 0) {
        showRatesStatus(`${addedCount} routes added. Click Save All Rates to apply live.`, 'success');
    } else {
        showRatesStatus('All suggested cities/towns are already in your rates list.', 'success');
    }
}

function removeUnsupportedAirportRoutes() {
    if (!_currentRates || !_currentRates.airportTransfers) return;

    const before = _currentRates.airportTransfers.length;
    _currentRates.airportTransfers = _currentRates.airportTransfers.filter((row) => {
        const province = normalizeTitleCase(row.province);
        const destination = normalizeTitleCase(row.destination);
        return isSupportedAirportProvince(province) && isSupportedAirportDestination(province, destination);
    });
    const removed = before - _currentRates.airportTransfers.length;

    renderRatesTables(_currentRates);
    initializeAirportRatesSuggestions();
    switchRatesTab('airport');

    if (removed > 0) {
        showRatesStatus(`${removed} non-frontend routes removed. Click Save All Rates to apply live.`, 'success');
    } else {
        showRatesStatus('No non-frontend routes found.', 'success');
    }
}

async function removeAirportRoute(routeId) {
    if (!_currentRates || !_currentRates.airportTransfers) return;
    if (!confirm('Remove this route?')) return;

    _currentRates.airportTransfers = _currentRates.airportTransfers.filter(r => r.id !== routeId);
    renderRatesTables(_currentRates);
    initializeAirportRatesSuggestions();
    switchRatesTab('airport');

    const didSave = await saveRates();
    showView('ratesManagement');

    if (didSave) {
        showRatesStatus('Route removed and saved. Frontend will update on next fetch.', 'success');
    }
}

function showRatesStatus(msg, type) {
    const el = document.getElementById('ratesStatusMsg');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
    el.style.background = type === 'success' ? '#ecfdf3' : '#fef2f2';
    el.style.color = type === 'success' ? '#166534' : '#991b1b';
    el.style.border = `1px solid ${type === 'success' ? '#86efac' : '#fecaca'}`;
    setTimeout(() => { el.style.display = 'none'; }, 3500);
}
