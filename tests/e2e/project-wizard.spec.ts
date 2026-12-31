import { test, expect } from '@playwright/test';

/**
 * E2E Test: Project Wizard Flow
 *
 * PRECONDITIONS:
 * - Both frontend (port 5173) and backend (port 4000) must be running
 * - Database should be seeded with minimal data
 *
 * These tests verify that the multi-step project creation wizard works correctly,
 * including Standard projects and QR Event projects with code generation.
 */

test.describe('Project Wizard - Standard Project', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to projects page
    await page.goto('http://localhost:5173/studio/projects');
    await page.waitForLoadState('networkidle');
  });

  test('should display New Project button', async ({ page }) => {
    const newProjectButton = page.locator('button:has-text("New Project")');
    await expect(newProjectButton).toBeVisible();
  });

  test('should open project wizard modal', async ({ page }) => {
    // Click New Project button
    const newProjectButton = page.locator('button:has-text("New Project")');
    await newProjectButton.click();

    // Wait for modal to appear
    await page.waitForTimeout(500);

    // Verify modal title
    const modalTitle = page.locator('text=Create New Project');
    await expect(modalTitle).toBeVisible();

    // Verify project type options are visible
    await expect(page.locator('text=Standard Project')).toBeVisible();
    await expect(page.locator('text=QR Event')).toBeVisible();
  });

  test('should create a standard project successfully', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Select Standard Project
    await page.locator('button:has-text("Standard Project")').click();

    // Fill in project details
    await page.locator('input[name="name"]').fill('Test Standard Project');
    await page.locator('select[name="assetCode"]').selectOption('USDC');
    await page.locator('input[name="budget"]').fill('1000');

    // Submit
    const createButton = page.locator('button:has-text("Create Project")');
    await expect(createButton).toBeEnabled();
    await createButton.click();

    // Wait for navigation or modal close
    await page.waitForTimeout(2000);

    // Verify project appears in list or detail view
    await expect(page.locator('text=Test Standard Project')).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Project Wizard - QR Event', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5173/studio/projects');
    await page.waitForLoadState('networkidle');
  });

  test('should display QR Event project type', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Verify QR Event option
    const qrEventButton = page.locator('text=QR Event');
    await expect(qrEventButton).toBeVisible();
  });

  test('should show event-specific fields for QR Event', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Select QR Event
    const qrEventCard = page.locator('button:has-text("QR Event")');
    await qrEventCard.click();

    // Wait for step transition
    await page.waitForTimeout(500);

    // Verify event-specific fields appear
    await expect(page.locator('label:has-text("Event Type")')).toBeVisible();
    await expect(page.locator('label:has-text("Start Date")')).toBeVisible();
    await expect(page.locator('label:has-text("End Date")')).toBeVisible();
    await expect(page.locator('label:has-text("Pool Size")')).toBeVisible();
    await expect(page.locator('label:has-text("Amount per Claim")')).toBeVisible();
  });

  test('should validate required fields', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Select QR Event
    await page.locator('button:has-text("QR Event")').click();
    await page.waitForTimeout(500);

    // Try to continue without filling fields
    const continueButton = page.locator('button:has-text("Continue")').first();

    // Button should be disabled or show validation errors
    const isDisabled = await continueButton.isDisabled();
    expect(isDisabled).toBeTruthy();
  });

  test('should walk through multi-step wizard', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Step 1: Select QR Event
    await page.locator('button:has-text("QR Event")').click();
    await page.waitForTimeout(500);

    // Step 2: Fill event details
    await page.locator('input[placeholder*="Enter project name"]').fill('E2E Test QR Event');
    await page.locator('select').first().selectOption('USDC');

    // Set dates (format: YYYY-MM-DD)
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const nextWeek = new Date();
    nextWeek.setDate(nextWeek.getDate() + 7);

    await page.locator('input[type="date"]').first().fill(tomorrow.toISOString().slice(0, 10));
    await page.locator('input[type="date"]').last().fill(nextWeek.toISOString().slice(0, 10));

    // Fill pool details
    await page.locator('input[type="number"]').first().fill('50'); // Pool size
    await page.locator('input[type="number"]').last().fill('25'); // Amount per claim

    // Continue to next step
    const continueButton = page.locator('button:has-text("Continue")').first();
    await expect(continueButton).toBeEnabled();
    await continueButton.click();

    await page.waitForTimeout(1000);

    // Step 3: Code generation
    // Verify we're on the code generation step
    await expect(page.locator('text=/Generate.*QR Codes/i')).toBeVisible();

    // Enter code quantity
    const codeQuantityInput = page.locator('input[type="number"]').last();
    await codeQuantityInput.fill('10');

    // Generate codes
    const generateButton = page.locator('button:has-text("Generate")').first();
    await expect(generateButton).toBeEnabled();
    await generateButton.click();

    // Wait for generation to complete
    await page.waitForTimeout(3000);

    // Verify success indicators (toast, success message, or navigation)
    // Check if we've been navigated to the project detail page or success state
    const successIndicator = page.locator('text=/success|created|generated/i');
    await expect(successIndicator).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Project Wizard - Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5173/studio/projects');
    await page.waitForLoadState('networkidle');
  });

  test('should allow closing the modal', async ({ page }) => {
    // Open wizard
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    // Verify modal is open
    await expect(page.locator('text=Create New Project')).toBeVisible();

    // Close modal (look for Cancel, Close, or X button)
    const closeButton = page.locator('button:has-text("Cancel")').first();
    await closeButton.click();

    // Wait for modal to close
    await page.waitForTimeout(500);

    // Verify modal is closed
    await expect(page.locator('text=Create New Project')).not.toBeVisible();
  });

  test('should allow going back in multi-step wizard', async ({ page }) => {
    // Open wizard and get to step 2
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);

    await page.locator('button:has-text("QR Event")').click();
    await page.waitForTimeout(500);

    // Look for a "Back" button
    const backButton = page.locator('button:has-text("Back")');

    // If back button exists, verify we can go back
    const hasBackButton = await backButton.isVisible().catch(() => false);
    if (hasBackButton) {
      await backButton.click();
      await page.waitForTimeout(500);

      // Should be back at project type selection
      await expect(page.locator('text=Standard Project')).toBeVisible();
    }
  });
});

test.describe('Project Detail - Actions', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5173/studio/projects');
    await page.waitForLoadState('networkidle');
  });

  test('should display project in list after creation', async ({ page }) => {
    // Create a project first
    await page.locator('button:has-text("New Project")').click();
    await page.waitForTimeout(500);
    await page.locator('button:has-text("Standard Project")').click();

    await page.locator('input[name="name"]').fill('List Visibility Test Project');
    await page.locator('select[name="assetCode"]').selectOption('XLM');
    await page.locator('input[name="budget"]').fill('500');

    const createButton = page.locator('button:has-text("Create Project")');
    await createButton.click();

    await page.waitForTimeout(2000);

    // Navigate back to projects list if we're on detail page
    const backButton = page.locator('button:has-text("Back to Projects")');
    const hasBackButton = await backButton.isVisible().catch(() => false);
    if (hasBackButton) {
      await backButton.click();
      await page.waitForTimeout(1000);
    }

    // Verify project appears in list
    await expect(page.locator('text=List Visibility Test Project')).toBeVisible({ timeout: 10000 });
  });

  test('should display project stats correctly', async ({ page }) => {
    // Navigate to an existing project (assumes seeded data)
    // For this test, we'll just verify the structure exists
    const projectCards = page.locator('[data-testid="project-card"]');
    const count = await projectCards.count();

    if (count > 0) {
      // Click the first project
      await projectCards.first().click();
      await page.waitForTimeout(1000);

      // Verify project detail sections are visible
      await expect(page.locator('text=/Recipients|BUDGET|SCHEDULE/i')).toBeVisible();
    }
  });
});
