# Webpage of the [PayShare - Expense Splitting System](https://github.com/ryvexs/paymentSystem)

PayShare is a simple, modern expense-splitting web app that helps groups divide bills fairly and calculate who owes whom. It provides an interactive interface for entering participants, adding products or expenses, selecting who paid, and generating the final split summary.

## Features

- Add multiple participants
- Enter products or expense items with prices
- Select the person who paid the bill
- Automatically calculate each person’s share
- Visual feedback and form validation
- Responsive, modern UI with clean styling
- Notification messages for success and validation errors

## Tech Stack

- **JavaScript** for app logic and calculations
- **HTML** for structure
- **CSS** for styling and responsive layout

## How It Works

1. Add all people involved in the expense.
2. Add the purchased products or items and their prices.
3. Choose who paid the bill.
4. Submit the form to calculate how much each participant owes or is owed.

## Project Structure

```text
paymentSystem/
├── index.html
├── styles.css
├── script.js
└── LICENSE
```

## Getting Started

### Prerequisites

A modern web browser is all you need.

### Run Locally

1. Clone the repository:
   ```bash
   git clone https://github.com/ryvexs/paymentSystem.git
   ```

2. Open the project folder:
   ```bash
   cd paymentSystem
   ```

3. Open `index.html` in your browser.

   You can also use a local server extension or a simple HTTP server for a better development experience.

## Usage

- Fill in participant names.
- Add expense items and their prices.
- Select the payer.
- Review the calculated split result.

## Validation and Notifications

The app includes built-in validation to ensure:

- Every participant has a name
- A payer is selected
- Product names and prices are filled in correctly

If something is missing, the app shows a helpful notification to guide the user.

## License

This project is licensed under the **GNU General Public License v2.0**. See the `LICENSE` file for details.

## Contributing

Contributions are welcome. If you’d like to improve the app, feel free to fork the repository and submit a pull request.

## Acknowledgements

- Built with a focus on simplicity and usability
- Styled with a modern, clean interface
